use std::collections::HashMap;
use std::fs;
use std::future::Future;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use futures_util::StreamExt;
use rand::{rngs::OsRng, RngCore};
use reqwest::{Client, RequestBuilder, Response, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, Mutex as AsyncMutex};
use url::Url;

use crate::ai::{
    build_ai_config_response, prioritize_custom_model, save_stored_ai_settings, AiConfigResponse,
    AiProviderId, AiProviderModelsGroup, AiRuntimeState, AiStreamEvent,
};

const ISSUER: &str = "https://auth.openai.com";
const AUTHORIZE_ENDPOINT: &str = "https://auth.openai.com/api/accounts/authorize";
const RESOURCE: &str = "https://api.openai.com/v1";
const DYNAMIC_CLIENT: &str = "dynamic_agent_client";
const SCOPES: &str =
    "openid profile email offline_access chatgpt.tokens.use.direct resource.invoke";
const PLAN_SCOPE: &str = "chatgpt.tokens.use.direct";
const LOGIN_TIMEOUT: Duration = Duration::from_secs(180);
const IO_TIMEOUT: Duration = Duration::from_secs(60);
const TOKEN_TIMEOUT: Duration = Duration::from_secs(15);
const REFRESH_MARGIN_SECS: i64 = 60;
const MAX_SSE_EVENT_BYTES: usize = 2 * 1024 * 1024;

pub(crate) const CHATGPT_SIGN_IN: &str =
    "Logga in med ChatGPT under Inställningar → AI eller välj en annan modell.";
const SESSION_ERROR: &str =
    "ChatGPT-sessionen har gått ut. Logga in igen under Inställningar → AI eller välj en annan modell.";
const PERMISSION_ERROR: &str =
    "ChatGPT-kontot saknar behörighet. Kontrollera kopplingen under Inställningar → AI eller välj en annan modell.";
const USAGE_ERROR: &str =
    "ChatGPT har nått en användningsgräns. Kontrollera kontot under Inställningar → AI eller välj en annan modell.";
const NETWORK_ERROR: &str = "Kunde inte nå ChatGPT. Försök igen.";
const REFRESH_NETWORK_ERROR: &str =
    "Kunde inte förnya ChatGPT-sessionen. Försök igen eller logga in under Inställningar → AI.";
const LOGIN_ERROR: &str = "Kunde inte koppla ChatGPT. Försök igen under Inställningar → AI.";
const SETTINGS_ERROR: &str = "Kunde inte uppdatera ChatGPT under Inställningar → AI.";
const LOGIN_CANCELLED: &str = "Inloggningen med ChatGPT avbröts.";
const STREAM_ERROR: &str = "Strömningen från ChatGPT avbröts innan svaret blev klart.";
const FALLBACK_ACCOUNT: &str = "Inloggad med ChatGPT";

type ChatGptResult<T> = Result<T, &'static str>;

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct StoredChatGpt {
    ext_agent_host_id: Option<String>,
    client_id: Option<String>,
    subject: Option<String>,
    tokens: Option<Tokens>,
    pub(crate) custom_model: Option<String>,
}

impl StoredChatGpt {
    pub(crate) fn connected(&self) -> bool {
        self.tokens.is_some()
    }

    pub(crate) fn account_label(&self) -> Option<String> {
        self.tokens
            .as_ref()
            .map(|tokens| tokens.account_label.clone())
    }
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: String,
    expires_at: i64,
    account_label: String,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: u64,
    client_id: Option<String>,
    id_token: Option<String>,
    scope: Option<String>,
}

impl TokenResponse {
    fn into_tokens(
        self,
        previous: Option<&Tokens>,
        identity: Option<&Value>,
    ) -> ChatGptResult<Tokens> {
        let refresh_token = self
            .refresh_token
            .filter(|token| !token.is_empty())
            .or_else(|| previous.map(|tokens| tokens.refresh_token.clone()))
            .ok_or(LOGIN_ERROR)?;
        if self.access_token.is_empty() || self.expires_in == 0 {
            return Err(LOGIN_ERROR);
        }

        // Access-token claims are display hints from the token endpoint. They never
        // establish account identity or authorize requests in the app.
        let account_label = identity
            .and_then(display_label)
            .or_else(|| previous.map(|tokens| tokens.account_label.clone()))
            .or_else(|| {
                jwt_payload(&self.access_token)
                    .as_ref()
                    .and_then(display_label)
            })
            .unwrap_or_else(|| FALLBACK_ACCOUNT.to_string());

        Ok(Tokens {
            access_token: self.access_token,
            refresh_token,
            expires_at: now().saturating_add(i64::try_from(self.expires_in).unwrap_or(i64::MAX)),
            account_label,
        })
    }
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn random_url_token() -> String {
    let mut random = [0; 32];
    OsRng.fill_bytes(&mut random);
    URL_SAFE_NO_PAD.encode(random)
}

fn host_id() -> String {
    let mut bytes = [0; 16];
    OsRng.fill_bytes(&mut bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let value = u128::from_be_bytes(bytes);
    format!(
        "urn:uuid:{:08x}-{:04x}-{:04x}-{:04x}-{:012x}",
        value >> 96,
        (value >> 80) & 0xffff,
        (value >> 64) & 0xffff,
        (value >> 48) & 0xffff,
        value & 0xffff_ffff_ffff
    )
}

fn jwt_payload(jwt: &str) -> Option<Value> {
    let payload = URL_SAFE_NO_PAD.decode(jwt.split('.').nth(1)?).ok()?;
    serde_json::from_slice(&payload).ok()
}

fn display_label(claims: &Value) -> Option<String> {
    ["email", "name"]
        .iter()
        .filter_map(|claim| claims.get(claim)?.as_str())
        .map(str::trim)
        .find(|label| {
            !label.is_empty() && label.len() <= 320 && !label.chars().any(char::is_control)
        })
        .map(str::to_string)
}

struct Endpoints {
    authorize: String,
    token: String,
    jwks: String,
    api: String,
}

impl Default for Endpoints {
    fn default() -> Self {
        Self {
            authorize: AUTHORIZE_ENDPOINT.into(),
            token: format!("{ISSUER}/api/accounts/oauth/token"),
            jwks: format!("{ISSUER}/.well-known/jwks.json"),
            api: RESOURCE.into(),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct TokenVersion {
    generation: u64,
    revision: u64,
}

#[derive(Default)]
struct Lifecycle {
    login_generation: u64,
    session_generation: u64,
    revision: u64,
    login: Option<ActiveLogin>,
}

impl Lifecycle {
    fn version(&self) -> TokenVersion {
        TokenVersion {
            generation: self.session_generation,
            revision: self.revision,
        }
    }

    fn invalidate_login(&mut self) -> Option<oneshot::Receiver<()>> {
        self.login_generation += 1;
        self.login.take().map(|login| {
            drop(login.cancel);
            login.finished
        })
    }

    fn invalidate_session(&mut self) -> Option<oneshot::Receiver<()>> {
        self.session_generation += 1;
        self.invalidate_login()
    }
}

struct ActiveLogin {
    cancel: oneshot::Sender<()>,
    finished: oneshot::Receiver<()>,
}

pub(crate) struct LoginAttempt {
    generation: u64,
    cancelled: oneshot::Receiver<()>,
    finished: oneshot::Sender<()>,
    host_id: String,
    client_id: Option<String>,
    subject: Option<String>,
}

struct RefreshFailure {
    version: TokenVersion,
    failed_at: Instant,
    message: &'static str,
}

pub(crate) struct ChatGptOAuth {
    endpoints: Endpoints,
    client: Client,
    lifecycle: Mutex<Lifecycle>,
    listener_slot: AsyncMutex<()>,
    refresh: AsyncMutex<Option<RefreshFailure>>,
    #[cfg(test)]
    mock: Option<axum::Router>,
}

impl Default for ChatGptOAuth {
    fn default() -> Self {
        Self::new(Endpoints::default())
    }
}

impl ChatGptOAuth {
    fn new(endpoints: Endpoints) -> Self {
        let client = Client::builder()
            .connect_timeout(TOKEN_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("ChatGPT HTTP client configuration");
        Self {
            endpoints,
            client,
            lifecycle: Mutex::default(),
            listener_slot: AsyncMutex::default(),
            refresh: AsyncMutex::default(),
            #[cfg(test)]
            mock: None,
        }
    }

    pub(crate) fn begin_login(&self, ai: &AiRuntimeState) -> ChatGptResult<LoginAttempt> {
        let mut lifecycle = self.lifecycle.lock().map_err(|_| SETTINGS_ERROR)?;
        lifecycle.invalidate_login();
        let mut settings = ai.settings.write().map_err(|_| SETTINGS_ERROR)?;
        if settings.chatgpt.ext_agent_host_id.is_none() {
            let mut next = settings.clone();
            next.chatgpt.ext_agent_host_id = Some(host_id());
            save_stored_ai_settings(&ai.config_dir, &next).map_err(|_| SETTINGS_ERROR)?;
            *settings = next;
        }
        let (cancel, cancelled) = oneshot::channel();
        let (finished, wait_until_finished) = oneshot::channel();
        lifecycle.login = Some(ActiveLogin {
            cancel,
            finished: wait_until_finished,
        });
        Ok(LoginAttempt {
            generation: lifecycle.login_generation,
            cancelled,
            finished,
            host_id: settings
                .chatgpt
                .ext_agent_host_id
                .clone()
                .ok_or(SETTINGS_ERROR)?,
            client_id: settings.chatgpt.client_id.clone(),
            subject: settings.chatgpt.subject.clone(),
        })
    }

    pub(crate) async fn sign_in(
        &self,
        ai: &AiRuntimeState,
        attempt: LoginAttempt,
    ) -> ChatGptResult<AiConfigResponse> {
        self.run_login(ai, attempt, LOGIN_TIMEOUT, open_browser)
            .await
    }

    async fn run_login<F: Future<Output = ChatGptResult<()>>>(
        &self,
        ai: &AiRuntimeState,
        mut attempt: LoginAttempt,
        deadline: Duration,
        open: impl FnOnce(Url) -> F,
    ) -> ChatGptResult<AiConfigResponse> {
        let result = tokio::select! {
            biased;
            _ = &mut attempt.cancelled => Err(LOGIN_CANCELLED),
            exchanged = tokio::time::timeout(deadline, self.exchange_code(
                &attempt.host_id, attempt.client_id.as_deref(), attempt.subject.as_deref(), open,
            )) => match exchanged {
                Ok(result) => result.and_then(|credentials| self.save_login(ai, attempt.generation, credentials)),
                Err(_) => Err("Inloggningen med ChatGPT tog för lång tid. Försök igen."),
            },
        };

        // Take only our own registration. A newer attempt may already be waiting for
        // the listener slot or using it after this attempt dropped its socket.
        if let Ok(mut lifecycle) = self.lifecycle.lock() {
            if lifecycle.login_generation == attempt.generation {
                lifecycle.login = None;
            }
        }
        let _ = attempt.finished.send(());
        result
    }

    async fn exchange_code<F: Future<Output = ChatGptResult<()>>>(
        &self,
        host_id: &str,
        saved_client_id: Option<&str>,
        saved_subject: Option<&str>,
        open: impl FnOnce(Url) -> F,
    ) -> ChatGptResult<LoginCredentials> {
        let state = random_url_token();
        let nonce = random_url_token();
        let verifier = random_url_token();
        let client_id = saved_client_id.unwrap_or(DYNAMIC_CLIENT);
        let (callback, redirect_uri) = {
            let _slot = self.listener_slot.lock().await;
            let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
                .await
                .map_err(|_| LOGIN_ERROR)?;
            let address = listener.local_addr().map_err(|_| LOGIN_ERROR)?;
            let redirect_uri = format!("http://{address}/callback");
            let mut url = Url::parse(&self.endpoints.authorize).map_err(|_| LOGIN_ERROR)?;
            url.query_pairs_mut().extend_pairs([
                ("client_id", client_id),
                ("ext_agent_host_id", host_id),
                ("response_type", "code"),
                ("redirect_uri", &redirect_uri),
                ("scope", SCOPES),
                ("resource", RESOURCE),
                ("state", &state),
                ("nonce", &nonce),
                ("code_challenge_method", "S256"),
                (
                    "code_challenge",
                    &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
                ),
            ]);
            if saved_client_id.is_none() {
                url.query_pairs_mut()
                    .append_pair("agent_name_hint", "fovea");
            }
            open(url).await?;
            (wait_for_callback(listener, &state).await?, redirect_uri)
        };
        self.redeem_callback(
            callback,
            &redirect_uri,
            &verifier,
            &nonce,
            saved_client_id,
            saved_subject,
        )
        .await
    }

    async fn redeem_callback(
        &self,
        callback: Callback,
        redirect_uri: &str,
        verifier: &str,
        nonce: &str,
        saved_client_id: Option<&str>,
        saved_subject: Option<&str>,
    ) -> ChatGptResult<LoginCredentials> {
        let code = callback.code.as_deref().ok_or(LOGIN_ERROR)?;
        let issued_client_id = match (saved_client_id, callback.client_id.as_deref()) {
            (Some(saved), Some(received)) if saved != received => return Err(LOGIN_ERROR),
            (Some(saved), _) => saved,
            (None, Some(issued)) if valid_client_id(issued) => issued,
            _ => return Err(LOGIN_ERROR),
        };
        let response = self
            .request_token(&[
                ("grant_type", "authorization_code"),
                ("client_id", issued_client_id),
                ("code", code),
                ("code_verifier", verifier),
                ("redirect_uri", redirect_uri),
                ("resource", RESOURCE),
            ])
            .await?;
        if response
            .scope
            .as_deref()
            .or(callback.scope.as_deref())
            .is_some_and(|scope| {
                !scope
                    .split_ascii_whitespace()
                    .any(|scope| scope == PLAN_SCOPE)
            })
        {
            return Err(PERMISSION_ERROR);
        }
        let issued_client_id = response.client_id.as_deref().unwrap_or(issued_client_id);
        if !valid_client_id(issued_client_id) {
            return Err(LOGIN_ERROR);
        }
        let identity = match response.id_token.as_deref() {
            Some(id_token) => Some(
                self.verify_identity(id_token, issued_client_id, nonce)
                    .await?,
            ),
            None => None,
        };
        let new_subject = identity.as_ref().and_then(|claims| claims["sub"].as_str());
        let _ = saved_subject;
        Ok(LoginCredentials {
            client_id: issued_client_id.to_owned(),
            subject: new_subject.map(str::to_string),
            tokens: response.into_tokens(None, identity.as_ref())?,
        })
    }

    async fn verify_identity(
        &self,
        jwt: &str,
        client_id: &str,
        nonce: &str,
    ) -> ChatGptResult<Value> {
        let (signed, signature) = jwt.rsplit_once('.').ok_or(LOGIN_ERROR)?;
        let (header, _) = signed.split_once('.').ok_or(LOGIN_ERROR)?;
        let header: Value =
            serde_json::from_slice(&decode_base64(header)?).map_err(|_| LOGIN_ERROR)?;
        let kid = header["kid"]
            .as_str()
            .filter(|kid| !kid.is_empty())
            .ok_or(LOGIN_ERROR)?;
        if header["alg"] != "RS256" {
            return Err(LOGIN_ERROR);
        }
        let keys: Value = self
            .send(self.client.get(&self.endpoints.jwks).timeout(TOKEN_TIMEOUT))
            .await
            .map_err(|_| LOGIN_ERROR)?
            .error_for_status()
            .map_err(|_| LOGIN_ERROR)?
            .json()
            .await
            .map_err(|_| LOGIN_ERROR)?;
        let key = keys["keys"]
            .as_array()
            .and_then(|keys| {
                keys.iter()
                    .find(|key| key["kid"].as_str() == Some(kid) && key["kty"] == "RSA")
            })
            .ok_or(LOGIN_ERROR)?;
        let public_key = ring::signature::RsaPublicKeyComponents {
            n: decode_base64(key["n"].as_str().ok_or(LOGIN_ERROR)?)?,
            e: decode_base64(key["e"].as_str().ok_or(LOGIN_ERROR)?)?,
        };
        public_key
            .verify(
                &ring::signature::RSA_PKCS1_2048_8192_SHA256,
                signed.as_bytes(),
                &decode_base64(signature)?,
            )
            .map_err(|_| LOGIN_ERROR)?;

        let claims = jwt_payload(jwt).ok_or(LOGIN_ERROR)?;
        let audience = &claims["aud"];
        let valid_audience = audience == client_id
            || audience.as_array().is_some_and(|values| {
                values.iter().any(|value| value == client_id)
                    && (values.len() == 1 || claims["azp"] == client_id)
            });
        if claims["iss"] != ISSUER
            || !valid_audience
            || claims["nonce"] != nonce
            || claims["exp"].as_i64().unwrap_or(0) <= now()
            || !claims["sub"]
                .as_str()
                .is_some_and(|subject| !subject.is_empty())
        {
            return Err(LOGIN_ERROR);
        }
        Ok(claims)
    }

    fn save_login(
        &self,
        ai: &AiRuntimeState,
        generation: u64,
        credentials: LoginCredentials,
    ) -> ChatGptResult<AiConfigResponse> {
        let mut lifecycle = self.lifecycle.lock().map_err(|_| SETTINGS_ERROR)?;
        if lifecycle.login_generation != generation {
            return Err(LOGIN_CANCELLED);
        }
        let mut settings = ai.settings.write().map_err(|_| SETTINGS_ERROR)?;
        let mut next = settings.clone();
        next.chatgpt.client_id = Some(credentials.client_id);
        next.chatgpt.subject = credentials.subject;
        next.chatgpt.tokens = Some(credentials.tokens);
        save_stored_ai_settings(&ai.config_dir, &next).map_err(|_| SETTINGS_ERROR)?;
        *settings = next;
        lifecycle.invalidate_session();
        ai.invalidate_models_cache();
        Ok(build_ai_config_response(&settings))
    }

    pub(crate) async fn cancel_login(
        &self,
        ai: &AiRuntimeState,
    ) -> ChatGptResult<AiConfigResponse> {
        let finished = self
            .lifecycle
            .lock()
            .map_err(|_| SETTINGS_ERROR)?
            .invalidate_login();
        if let Some(finished) = finished {
            let _ = finished.await;
        }
        let settings = ai.settings.read().map_err(|_| SETTINGS_ERROR)?;
        Ok(build_ai_config_response(&settings))
    }

    pub(crate) async fn disconnect(&self, ai: &AiRuntimeState) -> ChatGptResult<AiConfigResponse> {
        let (finished, cleanup) = {
            let mut lifecycle = self.lifecycle.lock().map_err(|_| SETTINGS_ERROR)?;
            let finished = lifecycle.invalidate_session();
            let mut settings = ai.settings.write().map_err(|_| SETTINGS_ERROR)?;
            let mut next = settings.clone();
            next.chatgpt.client_id = None;
            next.chatgpt.subject = None;
            next.chatgpt.tokens = None;
            save_stored_ai_settings(&ai.config_dir, &next).map_err(|_| SETTINGS_ERROR)?;
            *settings = next;
            ai.invalidate_models_cache();
            (finished, remove_corrupt_backups(&ai.config_dir))
        };
        if let Some(finished) = finished {
            let _ = finished.await;
        }
        cleanup?;
        let settings = ai.settings.read().map_err(|_| SETTINGS_ERROR)?;
        Ok(build_ai_config_response(&settings))
    }

    async fn send(&self, request: RequestBuilder) -> ChatGptResult<Response> {
        #[cfg(test)]
        if let Some(router) = &self.mock {
            return tests::send_mock_request(router.clone(), request).await;
        }
        request.send().await.map_err(|_| NETWORK_ERROR)
    }

    async fn request_token(&self, form: &[(&str, &str)]) -> ChatGptResult<TokenResponse> {
        let request = self
            .client
            .post(&self.endpoints.token)
            .form(form)
            .timeout(TOKEN_TIMEOUT);
        let response = self.send(request).await?;
        if !response.status().is_success() {
            return Err(match response.status().as_u16() {
                403 => PERMISSION_ERROR,
                429 => USAGE_ERROR,
                _ => LOGIN_ERROR,
            });
        }
        response.json().await.map_err(|_| LOGIN_ERROR)
    }

    async fn access_token(
        &self,
        ai: &Arc<AiRuntimeState>,
        rejected: Option<TokenVersion>,
    ) -> ChatGptResult<(String, TokenVersion)> {
        let (version, tokens, _) = self.session(ai)?;
        if rejected.is_some_and(|old| old.generation != version.generation) {
            return Err(SESSION_ERROR);
        }
        if rejected.is_none() && tokens.expires_at > now() + REFRESH_MARGIN_SECS {
            return Ok((tokens.access_token, version));
        }

        // The stream may be stopped by the user while the server is rotating the
        // refresh token. Keep the refresh and its guarded write alive independently.
        let ai = ai.clone();
        tokio::spawn(async move { ai.chatgpt.refresh_access(&ai, version, rejected).await })
            .await
            .map_err(|_| SESSION_ERROR)?
    }

    fn session(&self, ai: &AiRuntimeState) -> ChatGptResult<(TokenVersion, Tokens, String)> {
        let lifecycle = self.lifecycle.lock().map_err(|_| SETTINGS_ERROR)?;
        let settings = ai.settings.read().map_err(|_| SETTINGS_ERROR)?;
        let tokens = settings.chatgpt.tokens.clone().ok_or(CHATGPT_SIGN_IN)?;
        let client_id = settings.chatgpt.client_id.clone().ok_or(SESSION_ERROR)?;
        Ok((lifecycle.version(), tokens, client_id))
    }

    async fn refresh_access(
        &self,
        ai: &AiRuntimeState,
        observed: TokenVersion,
        rejected: Option<TokenVersion>,
    ) -> ChatGptResult<(String, TokenVersion)> {
        let mut last_failure = self.refresh.lock().await;
        let (version, tokens, client_id) = self.session(ai)?;
        if version.generation != observed.generation {
            return Err(SESSION_ERROR);
        }
        let needed = rejected.map_or_else(
            || version == observed && tokens.expires_at <= now() + REFRESH_MARGIN_SECS,
            |rejected| rejected == version,
        );
        if !needed {
            return Ok((tokens.access_token, version));
        }
        if let Some(failure) = last_failure.as_ref() {
            if failure.version == version && failure.failed_at.elapsed() < Duration::from_secs(5) {
                return Err(failure.message);
            }
        }

        let result = self
            .request_token(&[
                ("grant_type", "refresh_token"),
                ("client_id", &client_id),
                ("refresh_token", &tokens.refresh_token),
                ("resource", RESOURCE),
            ])
            .await
            .and_then(|response| {
                if response.scope.as_deref().is_some_and(|scope| {
                    !scope
                        .split_ascii_whitespace()
                        .any(|scope| scope == PLAN_SCOPE)
                }) {
                    return Err(PERMISSION_ERROR);
                }
                let issued = response.client_id.clone().unwrap_or(client_id);
                if !valid_client_id(&issued) {
                    return Err(SESSION_ERROR);
                }
                let refreshed = response.into_tokens(Some(&tokens), None)?;
                // Lifecycle changes and all writes share an ordering: lifecycle first,
                // then settings. No network request holds either synchronous lock.
                let mut lifecycle = self.lifecycle.lock().map_err(|_| SETTINGS_ERROR)?;
                if lifecycle.version() != version {
                    return Err(SESSION_ERROR);
                }
                let mut settings = ai.settings.write().map_err(|_| SETTINGS_ERROR)?;
                let mut next = settings.clone();
                let access = refreshed.access_token.clone();
                next.chatgpt.client_id = Some(issued);
                next.chatgpt.tokens = Some(refreshed);
                save_stored_ai_settings(&ai.config_dir, &next).map_err(|_| SETTINGS_ERROR)?;
                *settings = next;
                lifecycle.revision += 1;
                Ok((access, lifecycle.version()))
            });
        let result = result.map_err(|message| match message {
            LOGIN_ERROR => SESSION_ERROR,
            NETWORK_ERROR => REFRESH_NETWORK_ERROR,
            _ => message,
        });
        *last_failure = result.as_ref().err().map(|&message| RefreshFailure {
            version,
            failed_at: Instant::now(),
            message,
        });
        result
    }

    async fn send_with_token(
        &self,
        ai: &Arc<AiRuntimeState>,
        request: impl Fn() -> RequestBuilder,
        timeout: Duration,
    ) -> ChatGptResult<Response> {
        let (token, version) = self.access_token(ai, None).await?;
        let send = |token| async {
            tokio::time::timeout(timeout, self.send(request().bearer_auth(token)))
                .await
                .map_err(|_| NETWORK_ERROR)?
        };
        let mut response = send(token).await?;
        if response.status() == StatusCode::UNAUTHORIZED {
            let (token, _) = self.access_token(ai, Some(version)).await?;
            response = send(token).await?;
        }
        match response.status().as_u16() {
            200..=299 => Ok(response),
            401 => Err(SESSION_ERROR),
            403 => Err(PERMISSION_ERROR),
            429 => Err(USAGE_ERROR),
            404 => Err("ChatGPT-modellen hittades inte. Välj en annan modell."),
            _ => Err("ChatGPT kunde inte slutföra anropet. Försök igen."),
        }
    }

    pub(crate) async fn fetch_models(
        &self,
        ai: &Arc<AiRuntimeState>,
        custom: Option<&str>,
    ) -> AiProviderModelsGroup {
        let provider_id = AiProviderId::Chatgpt;
        let response = self
            .send_with_token(
                ai,
                || {
                    self.client
                        .get(format!("{}/models", self.endpoints.api))
                        .timeout(Duration::from_secs(5))
                },
                Duration::from_secs(5),
            )
            .await;
        let (mut models, display_names) = match response {
            Ok(response) => response
                .json::<Value>()
                .await
                .ok()
                .map(|catalog| read_model_catalog(&catalog))
                .unwrap_or_default(),
            Err(_) => Default::default(),
        };
        let source = if models.is_empty() {
            models = provider_id.fallback_models();
            "fallback"
        } else {
            "remote"
        };
        AiProviderModelsGroup {
            provider_id,
            label: provider_id.label(),
            models: prioritize_custom_model(models, custom),
            display_names,
            source,
        }
    }

    pub(crate) async fn stream_response(
        &self,
        ai: &Arc<AiRuntimeState>,
        model: &str,
        messages: Value,
        mut emit: impl FnMut(AiStreamEvent) -> bool,
    ) {
        let body = json!({
            "model": model,
            "stream": true,
            "store": false,
            "instructions": messages[0]["content"],
            "input": [{
                "role": "user",
                "content": messages[1]["content"],
            }],
        });
        let response = self
            .send_with_token(
                ai,
                || {
                    self.client
                        .post(format!("{}/responses", self.endpoints.api))
                        .json(&body)
                },
                IO_TIMEOUT,
            )
            .await;
        let result = match response {
            Ok(response) => read_responses_stream(response, &mut emit).await,
            Err(error) => Err(error),
        };
        if let Err(message) = result {
            emit(AiStreamEvent::error(message));
        }
    }
}

struct LoginCredentials {
    client_id: String,
    subject: Option<String>,
    tokens: Tokens,
}

fn valid_client_id(id: &str) -> bool {
    id.strip_prefix("oaiapp_").is_some_and(|suffix| {
        !suffix.is_empty()
            && suffix.len() <= 128
            && suffix
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    })
}

fn decode_base64(value: &str) -> ChatGptResult<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(value).map_err(|_| LOGIN_ERROR)
}

async fn open_browser(url: Url) -> ChatGptResult<()> {
    let endpoint = Url::parse(AUTHORIZE_ENDPOINT).map_err(|_| LOGIN_ERROR)?;
    if url.origin() != endpoint.origin()
        || url.path() != endpoint.path()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(LOGIN_ERROR);
    }
    #[cfg(target_os = "macos")]
    {
        use std::process::{Command, Stdio};
        let success = tokio::task::spawn_blocking(move || {
            Command::new("/usr/bin/open")
                .arg(url.as_str())
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .is_ok_and(|status| status.success())
        })
        .await
        .unwrap_or(false);
        if success {
            return Ok(());
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let success = tokio::task::spawn_blocking(move || {
            Command::new("rundll32.exe")
                .arg("url.dll,FileProtocolHandler")
                .arg(url.as_str())
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .is_ok_and(|status| status.success())
        })
        .await
        .unwrap_or(false);
        if success {
            return Ok(());
        }
    }
    Err("Kunde inte öppna webbläsaren för inloggning med ChatGPT.")
}

fn remove_corrupt_backups(config_dir: &Path) -> ChatGptResult<()> {
    let error =
        "ChatGPT kopplades från, men gamla kopior av AI-inställningarna kunde inte raderas.";
    let mut complete = true;
    for entry in fs::read_dir(config_dir).map_err(|_| error)? {
        match entry {
            Ok(entry)
                if entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("ai-settings.json.corrupt-") =>
            {
                if let Err(e) = fs::remove_file(entry.path()) {
                    complete &= e.kind() == ErrorKind::NotFound;
                }
            }
            Ok(_) => {}
            Err(_) => complete = false,
        }
    }
    if complete {
        Ok(())
    } else {
        Err(error)
    }
}

#[derive(Deserialize)]
struct Callback {
    state: String,
    code: Option<String>,
    error: Option<String>,
    client_id: Option<String>,
    scope: Option<String>,
}

async fn wait_for_callback(listener: TcpListener, state: &str) -> ChatGptResult<Callback> {
    const MAX_INVALID_REQUESTS: usize = 12;
    let mut invalid_requests = 0;
    loop {
        let (mut socket, _) = listener.accept().await.map_err(|_| LOGIN_ERROR)?;
        let callback =
            tokio::time::timeout(Duration::from_secs(2), read_callback(&mut socket, state))
                .await
                .ok()
                .flatten();
        match callback {
            Some(callback) if callback.error.is_some() => {
                drop(listener);
                callback_page(
                    &mut socket,
                    "200 OK",
                    "Inloggningen avbröts. Du kan stänga den här fliken.",
                )
                .await;
                return Err(LOGIN_CANCELLED);
            }
            Some(callback) if callback.code.as_ref().is_some_and(|code| !code.is_empty()) => {
                drop(listener);
                callback_page(&mut socket, "200 OK", "Tillbaka till Fovea för att slutföra inloggningen. Du kan stänga den här fliken.").await;
                return Ok(callback);
            }
            _ => {
                invalid_requests += 1;
                callback_page(&mut socket, "400 Bad Request", "Ogiltig begäran.").await;
                if invalid_requests >= MAX_INVALID_REQUESTS {
                    return Err(LOGIN_ERROR);
                }
            }
        }
    }
}

async fn read_callback(
    socket: &mut (impl tokio::io::AsyncRead + Unpin),
    state: &str,
) -> Option<Callback> {
    let mut buffer = [0; 8192];
    let mut length = 0;
    while length < buffer.len() {
        let read = socket.read(&mut buffer[length..]).await.ok()?;
        if read == 0 {
            break;
        }
        length += read;
        let mut headers = [httparse::EMPTY_HEADER; 32];
        let mut request = httparse::Request::new(&mut headers);
        match request.parse(&buffer[..length]).ok()? {
            httparse::Status::Partial => continue,
            httparse::Status::Complete(_) => {
                if request.method != Some("GET") {
                    return None;
                }
                let query = request.path?.strip_prefix("/callback?")?;
                let callback: Callback = serde_urlencoded::from_str(query).ok()?;
                return (callback.state == state).then_some(callback);
            }
        }
    }
    None
}

async fn callback_page(socket: &mut TcpStream, status: &str, message: &str) {
    let html = format!("<!doctype html><html lang=\"sv\"><meta charset=\"utf-8\"><title>Fovea</title><p>{message}</p></html>");
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\n\r\n{html}",
        html.len()
    );
    let _ = tokio::time::timeout(
        Duration::from_secs(2),
        socket.write_all(response.as_bytes()),
    )
    .await;
}

fn read_model_catalog(catalog: &Value) -> (Vec<String>, HashMap<String, String>) {
    let (entries, is_catalog) = match catalog["models"].as_array() {
        Some(entries) => (entries, true),
        None => match catalog["data"].as_array() {
            Some(entries) => (entries, false),
            None => return Default::default(),
        },
    };
    let mut models = Vec::new();
    let mut display_names = HashMap::new();
    for entry in entries {
        let id = if is_catalog {
            if entry["visibility"] != "list" {
                continue;
            }
            entry["slug"].as_str()
        } else {
            entry["id"].as_str()
        };
        let Some(id) = id.map(str::trim).filter(|id| !id.is_empty()) else {
            continue;
        };
        if models.iter().any(|model| model == id) {
            continue;
        }
        models.push(id.to_string());
        if let Some(name) = entry["display_name"]
            .as_str()
            .filter(|name| !name.trim().is_empty())
        {
            display_names.insert(id.to_string(), name.to_string());
        }
        if models.len() == 80 {
            break;
        }
    }
    (models, display_names)
}

#[derive(Default)]
struct ResponsesEvent {
    kind: Option<String>,
    data: String,
}

impl ResponsesEvent {
    fn read_line(&mut self, line: &str) -> ChatGptResult<Option<AiStreamEvent>> {
        if line.is_empty() {
            return self.take_event();
        }
        if let Some((field, value)) = line.split_once(':') {
            let value = value.strip_prefix(' ').unwrap_or(value);
            match field {
                "event" => self.kind = Some(value.to_string()),
                "data" => {
                    if self.data.len() + value.len() + 1 > MAX_SSE_EVENT_BYTES {
                        return Err(STREAM_ERROR);
                    }
                    self.data.push_str(value);
                    self.data.push('\n');
                }
                _ => {}
            }
        }
        Ok(None)
    }

    fn take_event(&mut self) -> ChatGptResult<Option<AiStreamEvent>> {
        let kind = self.kind.take();
        let data = std::mem::take(&mut self.data);
        if data.is_empty() || data.trim() == "[DONE]" {
            return Ok(None);
        }
        let payload: Value = serde_json::from_str(&data).map_err(|_| STREAM_ERROR)?;
        let kind = kind
            .as_deref()
            .filter(|kind| *kind != "message")
            .or_else(|| payload["type"].as_str());
        let event = match kind {
            Some("response.output_text.delta") => {
                payload["delta"].as_str().map(|delta| AiStreamEvent::Delta {
                    delta: delta.to_string(),
                })
            }
            Some("response.completed") => Some(AiStreamEvent::Done {
                finish_reason: Some("stop".into()),
            }),
            Some("response.incomplete") => Some(AiStreamEvent::Done {
                finish_reason: Some("length".into()),
            }),
            Some("response.failed" | "error") => {
                let code = payload["response"]["error"]["code"]
                    .as_str()
                    .or_else(|| payload["error"]["code"].as_str())
                    .or_else(|| payload["code"].as_str());
                return Err(match code {
                    Some(
                        "subscription_sharing_usage_limit_exceeded"
                        | "insufficient_quota"
                        | "rate_limit_exceeded",
                    ) => USAGE_ERROR,
                    Some(
                        "subscription_sharing_user_not_eligible"
                        | "chatpass_v2_scope_not_authorized"
                        | "chatpass_v2_invalid_authorization_context",
                    ) => PERMISSION_ERROR,
                    Some("subscription_sharing_invalid_user") => SESSION_ERROR,
                    Some("subscription_sharing_usage_unavailable") => {
                        "Kunde inte kontrollera användningen hos ChatGPT. Försök igen senare."
                    }
                    _ => "ChatGPT kunde inte slutföra svaret. Försök igen.",
                });
            }
            _ => None,
        };
        Ok(event)
    }
}

async fn read_responses_stream(
    response: Response,
    emit: &mut impl FnMut(AiStreamEvent) -> bool,
) -> ChatGptResult<()> {
    let mut bytes = response.bytes_stream();
    let mut partial_line = Vec::new();
    let mut event = ResponsesEvent::default();
    while let Some(chunk) = tokio::time::timeout(IO_TIMEOUT, bytes.next())
        .await
        .map_err(|_| STREAM_ERROR)?
    {
        let chunk = chunk.map_err(|_| STREAM_ERROR)?;
        for part in chunk.split_inclusive(|&byte| byte == b'\n') {
            if partial_line.len() + part.len() > MAX_SSE_EVENT_BYTES {
                return Err(STREAM_ERROR);
            }
            partial_line.extend_from_slice(part);
            if partial_line.ends_with(b"\n") {
                let line = std::str::from_utf8(&partial_line).map_err(|_| STREAM_ERROR)?;
                if let Some(event) =
                    event.read_line(line.strip_suffix("\r\n").unwrap_or(&line[..line.len() - 1]))?
                {
                    let terminal = matches!(event, AiStreamEvent::Done { .. });
                    if !emit(event) || terminal {
                        return Ok(());
                    }
                }
                partial_line.clear();
            }
        }
    }
    Err(STREAM_ERROR)
}

#[cfg(test)]
#[path = "chatgpt_oauth_tests.rs"]
mod tests;
