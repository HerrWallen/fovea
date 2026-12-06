use super::*;
use crate::ai::{
    ai_settings_file_path, apply_ai_settings_update, fetch_ai_models, load_stored_ai_settings,
};
use axum::{
    body::Body,
    extract::Form,
    http::HeaderMap,
    response::{IntoResponse, Response as AxumResponse},
    routing::{get, post},
    Json, Router,
};
use std::sync::atomic::{AtomicUsize, Ordering};
use tempfile::TempDir;
use tokio::{sync::Notify, task::JoinHandle};

const CODE: &str = "private-test-authorization-code";
const ACCESS: &str = "private-test-access-token";
const REFRESH: &str = "private-test-refresh-token";
const CLIENT: &str = "oaiapp_mock";
const COMPLETE: &str = "event: response.completed\r\ndata: {}\r\n\r\n";

struct Mock {
    ai: Arc<AiRuntimeState>,
    dir: TempDir,
    server: Option<JoinHandle<()>>,
}

impl Mock {
    fn start(routes: Router) -> Self {
        let dir = TempDir::new().unwrap();
        let mut ai = Self::runtime(&dir, "http://127.0.0.1");
        ai.chatgpt.mock = Some(routes);
        Self {
            ai: Arc::new(ai),
            dir,
            server: None,
        }
    }

    async fn start_tcp(dir: TempDir, routes: Router) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
        let ai = Self::runtime(&dir, &base);
        Self {
            ai: Arc::new(ai),
            dir,
            server: Some(server),
        }
    }

    fn runtime(dir: &TempDir, base: &str) -> AiRuntimeState {
        let mut ai = AiRuntimeState::new(dir.path().into());
        ai.chatgpt.endpoints = Endpoints {
            authorize: format!("{base}/authorize"),
            token: format!("{base}/token"),
            jwks: format!("{base}/jwks"),
            api: format!("{base}/v1"),
        };
        ai
    }

    fn set_session(&self, expires_at: i64) {
        let mut settings = self.ai.settings.write().unwrap();
        settings.chatgpt.client_id = Some(CLIENT.to_string());
        settings.chatgpt.tokens = Some(Tokens {
            access_token: ACCESS.to_string(),
            refresh_token: REFRESH.to_string(),
            expires_at,
            account_label: FALLBACK_ACCOUNT.to_string(),
        });
        save_stored_ai_settings(self.dir.path(), &settings).unwrap();
    }
}

impl Drop for Mock {
    fn drop(&mut self) {
        if let Some(server) = &self.server {
            server.abort();
        }
    }
}

pub(super) async fn send_mock_request(
    router: Router,
    request: RequestBuilder,
) -> ChatGptResult<Response> {
    use tower::ServiceExt;
    let request = request.build().map_err(|_| NETWORK_ERROR)?;
    let mut mock = axum::http::Request::builder()
        .method(request.method())
        .uri(request.url().as_str())
        .body(Body::from(
            request
                .body()
                .and_then(reqwest::Body::as_bytes)
                .unwrap_or_default()
                .to_vec(),
        ))
        .map_err(|_| NETWORK_ERROR)?;
    *mock.headers_mut() = request.headers().clone();
    let (parts, body) = router.oneshot(mock).await.unwrap().into_parts();
    Ok(
        axum::http::Response::from_parts(
            parts,
            reqwest::Body::wrap_stream(body.into_data_stream()),
        )
        .into(),
    )
}

async fn start_sign_in(
    ai: &Arc<AiRuntimeState>,
    deadline: Duration,
) -> (Url, JoinHandle<ChatGptResult<AiConfigResponse>>) {
    let (send_url, receive_url) = oneshot::channel();
    let ai = ai.clone();
    let task = tokio::spawn(async move {
        let attempt = ai.chatgpt.begin_login(&ai)?;
        ai.chatgpt
            .run_login(&ai, attempt, deadline, |url| async move {
                send_url.send(url).map_err(|_| LOGIN_ERROR)
            })
            .await
    });
    let url = tokio::time::timeout(Duration::from_secs(2), receive_url)
        .await
        .unwrap()
        .unwrap();
    (url, task)
}

fn callback_url(authorize_url: &Url, valid_state: bool) -> Url {
    let params: HashMap<_, _> = authorize_url.query_pairs().collect();
    let state = if valid_state {
        params["state"].as_ref()
    } else {
        "wrong-state"
    };
    let mut callback = Url::parse(&params["redirect_uri"]).unwrap();
    callback.query_pairs_mut().extend_pairs([
        ("code", CODE),
        ("state", state),
        ("client_id", CLIENT),
    ]);
    callback
}

fn token_json(access: &str) -> Value {
    json!({
        "access_token": access,
        "refresh_token": "private-new-refresh-token",
        "expires_in": 3600,
        "client_id": CLIENT,
        "scope": SCOPES,
    })
}

fn chatgpt_config(config: &AiConfigResponse) -> &crate::ai::AiProviderConfigSummary {
    config
        .providers
        .iter()
        .find(|p| p.id == AiProviderId::Chatgpt)
        .unwrap()
}

#[tokio::test]
async fn oauth_rejects_bad_callbacks_exchanges_pkce_and_migrates_settings() {
    let dir = TempDir::new().unwrap();
    fs::write(
        ai_settings_file_path(dir.path()),
        r#"{"openai":{"apiKey":"legacy-secret","customModel":"legacy-model"}}"#,
    )
    .unwrap();

    let (send_form, receive_form) = tokio::sync::mpsc::unbounded_channel();
    let mock = Mock::start_tcp(
        dir,
        Router::new().route(
            "/token",
            post(move |Form(form): Form<HashMap<String, String>>| {
                let send_form = send_form.clone();
                async move {
                    send_form.send(form).unwrap();
                    let claims = URL_SAFE_NO_PAD.encode(br#"{"email":"test@example.com"}"#);
                    Json(token_json(&format!("header.{claims}.signature")))
                }
            }),
        ),
    )
    .await;
    let mut receive_form = receive_form;

    let (authorize, task) = start_sign_in(&mock.ai, LOGIN_TIMEOUT).await;
    let params: HashMap<_, _> = authorize.query_pairs().collect();
    assert_eq!(params["client_id"], DYNAMIC_CLIENT);
    assert_eq!(params["agent_name_hint"], "fovea");
    assert_eq!(params["scope"], SCOPES);
    assert_eq!(params["resource"], RESOURCE);
    assert_eq!(params["response_type"], "code");
    assert_eq!(params["code_challenge_method"], "S256");
    assert_eq!(params["nonce"].len(), 43);
    assert!(params["ext_agent_host_id"].starts_with("urn:uuid:"));
    assert_eq!(
        load_stored_ai_settings(mock.dir.path())
            .chatgpt
            .ext_agent_host_id
            .as_deref(),
        Some(params["ext_agent_host_id"].as_ref())
    );
    let callback = callback_url(&authorize, true);
    assert_eq!(callback.host_str(), Some("127.0.0.1"));
    assert_eq!(callback.path(), "/callback");

    let client = Client::new();
    let mut wrong_path = callback.clone();
    wrong_path.set_path("/other");
    assert_eq!(client.get(wrong_path).send().await.unwrap().status(), 400);
    assert_eq!(
        client
            .get(callback_url(&authorize, false))
            .send()
            .await
            .unwrap()
            .status(),
        400
    );
    let mut duplicate_state = callback.clone();
    duplicate_state
        .query_pairs_mut()
        .append_pair("state", &params["state"]);
    assert_eq!(
        client.get(duplicate_state).send().await.unwrap().status(),
        400
    );
    assert!(receive_form.try_recv().is_err());

    let response = client.get(callback.clone()).send().await.unwrap();
    assert_eq!(response.status(), 200);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let page = response.text().await.unwrap();
    for secret in [CODE, ACCESS, REFRESH, params["state"].as_ref()] {
        assert!(!page.contains(secret));
    }
    assert!(client.get(callback).send().await.is_err());

    let config = task.await.unwrap().unwrap();
    let form = receive_form.recv().await.unwrap();
    assert_eq!(form["client_id"], CLIENT);
    assert_eq!(form["grant_type"], "authorization_code");
    assert_eq!(form["code"], CODE);
    assert_eq!(form["redirect_uri"], params["redirect_uri"]);
    assert_eq!(form["resource"], RESOURCE);
    assert_eq!(
        URL_SAFE_NO_PAD.encode(Sha256::digest(form["code_verifier"].as_bytes())),
        params["code_challenge"]
    );
    assert!(chatgpt_config(&config).configured);
    assert_eq!(
        chatgpt_config(&config).account_label.as_deref(),
        Some("test@example.com")
    );
    let serialized = serde_json::to_string(&config).unwrap();
    for secret in [
        CODE,
        "header.",
        "private-new-refresh-token",
        CLIENT,
        "legacy-secret",
    ] {
        assert!(!serialized.contains(secret));
    }

    mock.ai.chatgpt.disconnect(&mock.ai).await.unwrap();
    let (authorize_again, task) = start_sign_in(&mock.ai, LOGIN_TIMEOUT).await;
    let returning: HashMap<_, _> = authorize_again.query_pairs().collect();
    assert_eq!(returning["client_id"], DYNAMIC_CLIENT);
    assert_eq!(returning["ext_agent_host_id"], params["ext_agent_host_id"]);
    assert_ne!(returning["state"], params["state"]);
    assert_eq!(returning["agent_name_hint"], "fovea");
    assert_eq!(
        client
            .get(callback_url(&authorize_again, true))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    let reconnected = task.await.unwrap().unwrap();
    let _ = receive_form.recv().await.unwrap();
    assert!(chatgpt_config(&reconnected).configured);

    mock.ai.chatgpt.disconnect(&mock.ai).await.unwrap();
    assert!(!chatgpt_config(&mock.ai.chatgpt.cancel_login(&mock.ai).await.unwrap()).configured);
}

#[tokio::test]
async fn callback_parsing_checks_method_path_and_exact_state() {
    for (method, path, accepted) in [
        ("POST", "/callback?state=secret&code=mock-code", false),
        ("GET", "/other?state=secret&code=mock-code", false),
        ("GET", "/callback?state=secreT&code=mock-code", false),
        (
            "GET",
            "/callback?state=secret&state=secret&code=mock-code",
            false,
        ),
        ("GET", "/callback?state=secret&code=mock-code", true),
    ] {
        let request = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
        assert_eq!(
            read_callback(&mut request.as_bytes(), "secret")
                .await
                .is_some(),
            accepted
        );
    }
}

#[tokio::test]
async fn migrates_settings_and_removes_credentials_and_backups_without_network() {
    let dir = TempDir::new().unwrap();
    fs::write(
        ai_settings_file_path(dir.path()),
        r#"{"openai":{"apiKey":"legacy-secret","customModel":"legacy-model"}}"#,
    )
    .unwrap();
    let mut ai = Mock::runtime(&dir, "http://127.0.0.1");
    ai.chatgpt.mock = Some(Router::new().route(
        "/token",
        post(|Form(form): Form<HashMap<String, String>>| async move {
            assert_eq!(form["client_id"], CLIENT);
            assert_eq!(form["grant_type"], "authorization_code");
            assert_eq!(form["code"], CODE);
            assert_eq!(form["code_verifier"], "verifier");
            assert_eq!(form["redirect_uri"], "http://127.0.0.1:1234/callback");
            Json(token_json(ACCESS))
        }),
    ));
    let mock = Mock {
        ai: Arc::new(ai),
        dir,
        server: None,
    };
    let oauth = &mock.ai.chatgpt;
    let attempt = oauth.begin_login(&mock.ai).unwrap();
    let callback = Callback {
        state: "matching-state".into(),
        code: Some(CODE.into()),
        error: None,
        client_id: Some(CLIENT.into()),
        scope: Some(SCOPES.into()),
    };
    let credentials = oauth
        .redeem_callback(
            callback,
            "http://127.0.0.1:1234/callback",
            "verifier",
            "nonce",
            None,
            None,
        )
        .await
        .unwrap();
    let config = oauth
        .save_login(&mock.ai, attempt.generation, credentials)
        .unwrap();
    assert_eq!(
        chatgpt_config(&config).account_label.as_deref(),
        Some(FALLBACK_ACCOUNT)
    );
    let serialized = serde_json::to_string(&config).unwrap();
    for secret in [
        CODE,
        ACCESS,
        "private-new-refresh-token",
        CLIENT,
        "legacy-secret",
    ] {
        assert!(!serialized.contains(secret));
    }

    let update = serde_json::from_value(json!({"providers": [{
        "id": "chatgpt", "customModel": "own-model", "apiKey": "must-not-be-saved",
        "baseUrl": "https://must-not-be-used.invalid",
    }]}))
    .unwrap();
    {
        let mut settings = mock.ai.settings.write().unwrap();
        *settings = apply_ai_settings_update(&settings, update).unwrap();
        save_stored_ai_settings(mock.dir.path(), &settings).unwrap();
    }
    let stored = fs::read_to_string(ai_settings_file_path(mock.dir.path())).unwrap();
    assert!(!stored.contains("must-not-"));
    assert!(stored.contains("private-new-refresh-token"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(ai_settings_file_path(mock.dir.path()))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    let corrupt = mock.dir.path().join("ai-settings.json.corrupt-123");
    fs::write(&corrupt, stored).unwrap();
    let disconnected = mock.ai.chatgpt.disconnect(&mock.ai).await.unwrap();
    assert!(!corrupt.exists());
    assert!(!chatgpt_config(&disconnected).configured);
    let settings = load_stored_ai_settings(mock.dir.path());
    assert!(settings.chatgpt.tokens.is_none());
    assert_eq!(settings.chatgpt.custom_model.as_deref(), Some("own-model"));
    assert_eq!(settings.openai.api_key.as_deref(), Some("legacy-secret"));
    assert_eq!(
        settings.openai.custom_model.as_deref(),
        Some("legacy-model")
    );
}

#[tokio::test]
async fn cancels_replaces_and_times_out_callback_listeners() {
    let mock = Mock::start(Router::new());
    let client = Client::new();

    let (first_url, first) = start_sign_in(&mock.ai, LOGIN_TIMEOUT).await;
    let (second_url, second) = start_sign_in(&mock.ai, LOGIN_TIMEOUT).await;
    assert_eq!(first.await.unwrap().unwrap_err(), LOGIN_CANCELLED);
    assert!(client
        .get(callback_url(&first_url, true))
        .send()
        .await
        .is_err());
    mock.ai.chatgpt.cancel_login(&mock.ai).await.unwrap();
    assert_eq!(second.await.unwrap().unwrap_err(), LOGIN_CANCELLED);
    assert!(client
        .get(callback_url(&second_url, true))
        .send()
        .await
        .is_err());

    let (timed_url, timed) = start_sign_in(&mock.ai, Duration::from_millis(100)).await;
    assert!(timed.await.unwrap().unwrap_err().contains("för lång tid"));
    assert!(client
        .get(callback_url(&timed_url, true))
        .send()
        .await
        .is_err());
    assert!(!mock.ai.settings.read().unwrap().chatgpt.connected());
}

#[tokio::test]
async fn denial_or_cancel_during_exchange_does_not_connect() {
    let token_started = Arc::new(Notify::new());
    let finish_exchange = Arc::new(Notify::new());
    let mock = Mock::start(Router::new().route(
        "/token",
        post({
            let started = token_started.clone();
            let finish = finish_exchange.clone();
            move || {
                let started = started.clone();
                let finish = finish.clone();
                async move {
                    started.notify_one();
                    finish.notified().await;
                    Json(token_json(ACCESS))
                }
            }
        }),
    ));
    let client = Client::new();
    let (authorize, task) = start_sign_in(&mock.ai, LOGIN_TIMEOUT).await;
    let mut denied = callback_url(&authorize, true);
    denied
        .query_pairs_mut()
        .append_pair("error", "access_denied");
    assert_eq!(client.get(denied).send().await.unwrap().status(), 200);
    assert_eq!(task.await.unwrap().unwrap_err(), LOGIN_CANCELLED);
    assert!(
        tokio::time::timeout(Duration::from_millis(20), token_started.notified())
            .await
            .is_err()
    );

    let (authorize, task) = start_sign_in(&mock.ai, LOGIN_TIMEOUT).await;
    assert_eq!(
        client
            .get(callback_url(&authorize, true))
            .send()
            .await
            .unwrap()
            .status(),
        200
    );
    tokio::time::timeout(Duration::from_secs(2), token_started.notified())
        .await
        .unwrap();
    mock.ai.chatgpt.cancel_login(&mock.ai).await.unwrap();
    finish_exchange.notify_one();
    assert_eq!(task.await.unwrap().unwrap_err(), LOGIN_CANCELLED);
    assert!(!load_stored_ai_settings(mock.dir.path()).chatgpt.connected());
}

fn sse(body: impl Into<Body>) -> AxumResponse {
    ([("content-type", "text/event-stream")], body.into()).into_response()
}

fn messages() -> Value {
    json!([{"role": "system", "content": "Instruktion"}, {"role": "user", "content": "Text"}])
}

async fn stream(ai: &Arc<AiRuntimeState>) -> Vec<Value> {
    let mut events = Vec::new();
    ai.chatgpt
        .stream_response(ai, "mock-model", messages(), |event| {
            events.push(serde_json::to_value(event).unwrap());
            true
        })
        .await;
    events
}

#[tokio::test]
async fn model_fetch_and_chat_share_one_proactive_refresh_and_cache_models() {
    let refreshes = Arc::new(AtomicUsize::new(0));
    let model_queries = Arc::new(AtomicUsize::new(0));
    let router = Router::new()
        .route("/token", post({
            let refreshes = refreshes.clone();
            move |Form(form): Form<HashMap<String, String>>| {
                let refreshes = refreshes.clone();
                async move {
                    assert_eq!(form["grant_type"], "refresh_token");
                    assert_eq!(form["refresh_token"], REFRESH);
                    assert_eq!(form["client_id"], CLIENT);
                    assert_eq!(form["resource"], RESOURCE);
                    refreshes.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(30)).await;
                    Json(token_json("rotated"))
                }
            }
        }))
        .route("/v1/models", get({
            let model_queries = model_queries.clone();
            move |headers: HeaderMap| {
                let model_queries = model_queries.clone();
                async move {
                    if headers["authorization"] != "Bearer rotated" {
                        return StatusCode::FORBIDDEN.into_response();
                    }
                    model_queries.fetch_add(1, Ordering::SeqCst);
                    Json(json!({"models": [
                        {"slug": "featured", "display_name": "Featured", "visibility": "list"},
                        {"slug": "hidden", "visibility": "hide"}
                    ]})).into_response()
                }
            }
        }))
        .route("/v1/responses", post(|headers: HeaderMap, Json(body): Json<Value>| async move {
            assert_eq!(headers["authorization"], "Bearer rotated");
            assert_eq!(body, json!({
                "instructions":"Instruktion", "input":[{"role":"user","content":"Text"}], "model":"mock-model", "store":false, "stream":true
            }));
            sse(COMPLETE)
        }));
    let mock = Mock::start(router);
    mock.set_session(now() + 5);
    mock.ai.settings.write().unwrap().chatgpt.custom_model = Some("own-model".into());
    let (models, result) = tokio::join!(fetch_ai_models(&mock.ai, false), stream(&mock.ai));
    let models = models.unwrap();
    assert_eq!(models.providers[0].models, ["own-model", "featured"]);
    assert_eq!(models.providers[0].display_names["featured"], "Featured");
    assert_eq!(models.providers[0].source, "remote");
    assert_eq!(result, [json!({"type": "done", "finishReason": "stop"})]);
    assert_eq!(refreshes.load(Ordering::SeqCst), 1);
    let stored = load_stored_ai_settings(mock.dir.path())
        .chatgpt
        .tokens
        .unwrap();
    assert_eq!(stored.refresh_token, "private-new-refresh-token");
    assert_eq!(stored.access_token, "rotated");

    fetch_ai_models(&mock.ai, false).await.unwrap();
    assert_eq!(model_queries.load(Ordering::SeqCst), 1);
    mock.ai.chatgpt.disconnect(&mock.ai).await.unwrap();
    assert!(fetch_ai_models(&mock.ai, false)
        .await
        .unwrap()
        .providers
        .is_empty());
    mock.set_session(now() + 3600);
    // A disconnected session must not reuse the previous catalog.
    assert_eq!(
        fetch_ai_models(&mock.ai, false).await.unwrap().providers[0].source,
        "fallback"
    );
    assert_eq!(model_queries.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn late_refresh_cannot_restore_tokens_after_disconnect_and_cancel_login_preserves_session() {
    for disconnect in [true, false] {
        let started = Arc::new(Notify::new());
        let finish = Arc::new(Notify::new());
        let mock = Mock::start(Router::new().route(
            "/token",
            post({
                let started = started.clone();
                let finish = finish.clone();
                move || {
                    let started = started.clone();
                    let finish = finish.clone();
                    async move {
                        started.notify_one();
                        finish.notified().await;
                        Json(token_json("rotated-access"))
                    }
                }
            }),
        ));
        mock.set_session(now() - 1);
        let ai = mock.ai.clone();
        let task = tokio::spawn(async move { ai.chatgpt.access_token(&ai, None).await });
        tokio::time::timeout(Duration::from_secs(2), started.notified())
            .await
            .unwrap();
        if disconnect {
            mock.ai.chatgpt.disconnect(&mock.ai).await.unwrap();
        } else {
            mock.ai.chatgpt.cancel_login(&mock.ai).await.unwrap();
        }
        finish.notify_one();
        let refresh_result = task.await.unwrap();
        let stored = load_stored_ai_settings(mock.dir.path()).chatgpt;
        if disconnect {
            assert_eq!(refresh_result.err(), Some(SESSION_ERROR));
            assert!(stored.tokens.is_none());
        } else {
            assert_eq!(
                refresh_result.unwrap().0,
                "rotated-access".to_string()
            );
            assert_eq!(
                stored.tokens.map(|tokens| tokens.access_token).as_deref(),
                Some("rotated-access")
            );
        }
    }
}

#[tokio::test]
async fn responses_stream_maps_delta_all_terminal_events_and_premature_eof() {
    let streams = [
        (COMPLETE, json!({"type":"done","finishReason":"stop"})),
        ("event: response.incomplete\ndata: {}\n\n", json!({"type":"done","finishReason":"length"})),
        ("event: response.failed\ndata: {\"response\":{\"error\":{\"code\":\"subscription_sharing_usage_limit_exceeded\",\"message\":\"private-test-access-token\"}}}\n\n",
            json!({"type":"error","errorCode":"ai_stream_error","message":USAGE_ERROR})),
        ("event: error\ndata: {\"code\":\"subscription_sharing_invalid_user\"}\n\n",
            json!({"type":"error","errorCode":"ai_stream_error","message":SESSION_ERROR})),
        ("data: [DONE]\n\n", json!({"type":"error","errorCode":"ai_stream_error","message":STREAM_ERROR})),
        ("event: response.completed\ndata: {}\n", json!({"type":"error","errorCode":"ai_stream_error","message":STREAM_ERROR})),
    ];
    for (terminal, expected) in streams {
        let mock = Mock::start(Router::new().route("/v1/responses", post(move || async move {
            let delta = "event: response.output_text.delta\r\ndata: {\r\ndata: \"delta\":\"Värld\"}\r\n\r\n";
            let split = delta.find('ä').unwrap() + 1;
            let chunks = [
                Ok::<_, std::io::Error>(delta.as_bytes()[..split].to_vec()),
                Ok(delta.as_bytes()[split..].to_vec()),
                Ok(terminal.as_bytes().to_vec()),
            ];
            sse(Body::from_stream(futures_util::stream::iter(chunks)))
        })));
        mock.set_session(now() + 3600);
        assert_eq!(
            stream(&mock.ai).await,
            [json!({"type":"delta","delta":"Värld"}), expected]
        );
    }
}

#[tokio::test]
async fn responses_retry_one_401_and_map_definitive_http_errors_without_secrets() {
    for (first, retry, expected) in [
        (401, 200, json!({"type":"done","finishReason":"stop"})),
        (401, 401, json!({"type":"error","errorCode":"ai_stream_error","message":SESSION_ERROR})),
        (403, 403, json!({"type":"error","errorCode":"ai_stream_error","message":PERMISSION_ERROR})),
        (429, 429, json!({"type":"error","errorCode":"ai_stream_error","message":USAGE_ERROR})),
    ] {
        let requests = Arc::new(AtomicUsize::new(0));
        let refreshes = Arc::new(AtomicUsize::new(0));
        let router = Router::new()
            .route(
                "/token",
                post({
                    let refreshes = refreshes.clone();
                    move || {
                        let refreshes = refreshes.clone();
                        async move {
                            refreshes.fetch_add(1, Ordering::SeqCst);
                            Json(token_json("rotated"))
                        }
                    }
                }),
            )
            .route(
                "/v1/responses",
                post({
                    let requests = requests.clone();
                    move |headers: HeaderMap| {
                        let requests = requests.clone();
                        async move {
                            let is_retry = requests.fetch_add(1, Ordering::SeqCst) != 0;
                            let upstream_status = if is_retry {
                                assert_eq!(headers["authorization"], "Bearer rotated");
                                retry
                            } else {
                                assert_eq!(headers["authorization"], format!("Bearer {ACCESS}"));
                                first
                            };
                            if upstream_status == 200 {
                                sse(COMPLETE)
                            } else {
                                (StatusCode::from_u16(upstream_status).unwrap(), REFRESH)
                                    .into_response()
                            }
                        }
                    }
                }),
            );
        let mock = Mock::start(router);
        mock.set_session(now() + 3600);
        assert_eq!(stream(&mock.ai).await, [expected]);
        assert_eq!(
            requests.load(Ordering::SeqCst),
            if first == 401 { 2 } else { 1 }
        );
        assert_eq!(refreshes.load(Ordering::SeqCst), usize::from(first == 401));
    }
}
