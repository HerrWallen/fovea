use super::*;
use serde_json::Value;
use std::cmp::Ordering;
use std::fs;
use tempfile::TempDir;

fn make_service() -> (TempDir, FsService) {
    let dir = TempDir::new().unwrap();
    let real = fs::canonicalize(dir.path()).unwrap();
    (dir, FsService::new(real))
}

#[test]
fn templates_autodetect_on_each_index_read_with_deterministic_precedence() {
    let (tmp, svc) = make_service();
    let index = svc.list_index("", "attachments").unwrap();
    assert_eq!(
        (index.templates_dir.as_str(), index.templates_dir_status),
        ("", "none")
    );
    fs::create_dir_all(tmp.path().join("Nested/Templates")).unwrap();
    assert_eq!(
        svc.list_index("", "attachments")
            .unwrap()
            .templates_dir_status,
        "none"
    );

    fs::create_dir_all(tmp.path().join("tEMPLATES/Möten")).unwrap();
    fs::write(tmp.path().join("tEMPLATES/Möten/Vecka.md"), "# Möte").unwrap();
    let index = svc.list_index("", "attachments").unwrap();
    assert_eq!(
        (index.templates_dir.as_str(), index.templates_dir_status),
        ("tEMPLATES", "autodetected")
    );
    assert!(index.files.contains(&"tEMPLATES/Möten/Vecka.md".into()));

    if !tmp.path().join("TEMPLATES").exists() {
        fs::create_dir(tmp.path().join("TEMPLATES")).unwrap();
        assert_eq!(
            svc.list_index("", "attachments").unwrap().templates_dir,
            "TEMPLATES"
        );
        fs::create_dir(tmp.path().join("templates")).unwrap();
        assert_eq!(
            svc.list_index("", "attachments").unwrap().templates_dir,
            "templates"
        );
        fs::create_dir(tmp.path().join("Templates")).unwrap();
    } else {
        fs::rename(tmp.path().join("tEMPLATES"), tmp.path().join("Templates")).unwrap();
    }
    assert_eq!(
        svc.list_index("", "attachments").unwrap().templates_dir,
        "Templates"
    );
}

#[test]
fn templates_explicit_missing_directory_does_not_fall_back() {
    let (tmp, svc) = make_service();
    fs::create_dir(tmp.path().join("Templates")).unwrap();
    let svc = svc.with_templates_dir("Möten/Mina mallar".into());
    let index = svc.list_index("", "attachments").unwrap();
    assert_eq!(index.templates_dir, "Möten/Mina mallar");
    assert_eq!(index.templates_dir_status, "missing");
    fs::create_dir_all(tmp.path().join("Möten/Mina mallar")).unwrap();
    assert_eq!(
        svc.list_index("", "attachments")
            .unwrap()
            .templates_dir_status,
        "configured"
    );
    for invalid in [".templates", "../x"] {
        assert!(svc
            .clone()
            .with_templates_dir(invalid.into())
            .list_index("", "attachments")
            .is_err());
    }
}

#[test]
fn crud_etag_conflict_and_force_save() {
    let (_tmp, svc) = make_service();
    let created = svc.create_file("", "Anteckning", "# Hej\n").unwrap();
    assert_eq!(created.path, "Anteckning.md");
    assert_eq!(created.name, "Anteckning.md");

    // Duplicate create returns 409
    let dup = svc.create_file("", "Anteckning.md", "x").unwrap_err();
    assert_eq!(dup.status, 409);
    assert_eq!(dup.code, "already_exists");

    // Save with matching ETag succeeds
    let saved = svc
        .save_file("Anteckning.md", "# Uppdaterad\n", Some(&created.etag), false)
        .unwrap();
    assert_eq!(saved.path, "Anteckning.md");

    // Save with stale ETag returns 409 conflict with currentEtag
    let conflict = svc
        .save_file("Anteckning.md", "# Konflikt\n", Some("stale-etag"), false)
        .unwrap_err();
    assert_eq!(conflict.status, 409);
    assert_eq!(conflict.code, "conflict");
    assert_eq!(
        conflict
            .details
            .unwrap()
            .get("currentEtag")
            .unwrap()
            .as_str(),
        Some(saved.etag.as_str())
    );

    // Force save overwrites despite stale ETag
    let forced = svc
        .save_file("Anteckning.md", "# Överskriven\n", Some("stale-etag"), true)
        .unwrap();
    assert_eq!(
        svc.read_file("Anteckning.md").unwrap().content,
        "# Överskriven\n"
    );
    assert!(!forced.etag.is_empty());

    // No leftover temp files in root
    let entries: Vec<String> = fs::read_dir(&svc.root_real_path)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(entries, vec!["Anteckning.md"]);
}

#[test]
fn rename_move_and_folder_operations() {
    let (_tmp, svc) = make_service();
    svc.create_folder("", "projekt").unwrap();
    svc.create_file("", "utkast", "text").unwrap();

    let renamed = svc.rename_file("utkast.md", "klart").unwrap();
    assert_eq!(renamed.old_path, "utkast.md");
    assert_eq!(renamed.path, "klart.md");

    let moved = svc.move_file("klart.md", "projekt").unwrap();
    assert_eq!(moved.path, "projekt/klart.md");

    // Deleting non-empty folder must fail with 409
    let not_empty = svc.delete_empty_folder("projekt").unwrap_err();
    assert_eq!(not_empty.status, 409);
    assert_eq!(not_empty.code, "folder_not_empty");

    // Folder with hidden file is also non-empty on disk
    svc.create_folder("", "dold-mapp").unwrap();
    fs::write(svc.root_real_path.join("dold-mapp").join(".keep"), "x").unwrap();
    let hidden_not_empty = svc.delete_empty_folder("dold-mapp").unwrap_err();
    assert_eq!(hidden_not_empty.status, 409);

    // Truly empty folder succeeds
    svc.create_folder("", "tom").unwrap();
    let deleted = svc.delete_empty_folder("tom").unwrap();
    assert_eq!(deleted.deleted_path, "tom");
}

#[test]
fn trash_collisions_and_restore_with_suffix() {
    let (_tmp, svc) = make_service();
    svc.create_folder("", "notes").unwrap();
    svc.create_file("notes", "a.md", "v1").unwrap();

    let t1 = svc.trash_file("notes/a.md").unwrap();
    assert_eq!(t1.trashed_path, "notes/a.md");

    // Recreate same name and trash again -> collision suffix -2
    svc.create_file("notes", "a.md", "v2").unwrap();
    let t2 = svc.trash_file("notes/a.md").unwrap();
    assert_eq!(t2.trashed_path, "notes/a-2.md");

    let list = svc.list_trash().unwrap();
    assert_eq!(list.items.len(), 2);

    // Create file at original path, then restore t1 -> gets (återställd) suffix
    svc.create_file("notes", "a.md", "v3").unwrap();
    let restored = svc
        .restore_trash_file("notes/a.md", crate::settings::Language::En)
        .unwrap();
    assert!(restored.renamed);
    assert_eq!(restored.name, "a (restored).md");
    assert_eq!(restored.restored_path, "notes/a (restored).md");
}

#[test]
fn search_content_snippets_dir_filter_and_truncation() {
    let (_tmp, svc) = make_service();
    svc.create_folder("", "sub").unwrap();
    svc.create_file("", "root.md", "Här finns åäö och Kaffe på rad ett.\nMer kaffe här.\n")
        .unwrap();
    svc.create_file("sub", "nested.md", "Bara kaffe i undermappen.\n")
        .unwrap();

    let all = svc.search_content("kaffe", "").unwrap();
    assert_eq!(all.hits.len(), 2);
    assert!(!all.truncated);

    let sub_only = svc.search_content("kaffe", "sub").unwrap();
    assert_eq!(sub_only.hits.len(), 1);
    assert_eq!(sub_only.hits[0].path, "sub/nested.md");
    assert_eq!(sub_only.hits[0].snippets[0].line, 1);

    // Less than 2 chars returns empty
    let short = svc.search_content("k", "").unwrap();
    assert!(short.hits.is_empty());
}

#[test]
fn search_content_options_clamping_and_same_line_counts() {
    let (_tmp, svc) = make_service();
    let long_line = format!(
        "{} salvia och salvia igen {}",
        "A".repeat(90),
        "B".repeat(120)
    );
    let content = format!(
        "{long_line}\nRad 2 salvia\nRad 3 salvia\nRad 4 salvia\nRad 5 salvia\nRad 6 salvia\n"
    );
    svc.create_file("", "lang.md", &content).unwrap();

    // Standard: 2 snippets, ~100 chars, total_matches = 6 lines (not 7 occurrences)
    let def = svc.search_content("salvia", "").unwrap();
    assert_eq!(def.hits.len(), 1);
    assert_eq!(def.hits[0].total_matches, 6);
    assert_eq!(def.hits[0].snippets.len(), 2);
    assert!(def.hits[0].snippets[0].text.chars().count() <= 102);

    // Storsök options: 4 snippets, 180 chars
    let big = svc
        .search_content_with_options(
            "salvia",
            "",
            SearchContentOptions {
                max_snippets: Some(4),
                context_chars: Some(180),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(big.hits[0].total_matches, 6);
    assert_eq!(big.hits[0].snippets.len(), 4);
    assert!(big.hits[0].snippets[0].text.chars().count() > 140);
    assert!(big.hits[0].snippets[0].text.chars().count() <= 182);

    // Clamping low & high bounds
    let low = svc
        .search_content_with_options(
            "salvia",
            "",
            SearchContentOptions {
                max_snippets: Some(-5),
                context_chars: Some(5),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(low.hits[0].snippets.len(), 1);
    assert!(low.hits[0].snippets[0].text.chars().count() <= 42);

    let high = svc
        .search_content_with_options(
            "salvia",
            "",
            SearchContentOptions {
                max_snippets: Some(999),
                context_chars: Some(9999),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(high.hits[0].snippets.len(), 6);
}

#[test]
fn image_assets_magic_bytes_size_limit_and_svg_read() {
    let (_tmp, svc) = make_service();
    // Minimal valid PNG header
    let png = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00];
    let uploaded = svc
        .save_image_asset("attachments", &png, Some("Skärmbild ÅÄÖ.png"))
        .unwrap();
    assert_eq!(uploaded.path, "attachments/skarmbild-aao.png");
    assert_eq!(uploaded.mime, "image/png");

    // attachments folder hidden from tree & index when it has no .md files
    let idx = svc.list_index("", "attachments").unwrap();
    assert!(!idx.dirs.contains(&"attachments".to_string()));
    let tree = svc.list_directory("", "attachments").unwrap();
    assert!(tree.entries.iter().all(|e| e.name != "attachments"));

    // Reject SVG upload (415)
    let svg_bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>";
    let err = svc
        .save_image_asset("attachments", svg_bytes, Some("x.svg"))
        .unwrap_err();
    assert_eq!(err.status, 415);

    // Reject > 10 MiB (413)
    let huge = vec![0u8; MAX_UPLOAD_IMAGE_BYTES + 1];
    let too_big = svc
        .save_image_asset("attachments", &huge, Some("big.png"))
        .unwrap_err();
    assert_eq!(too_big.status, 413);

    // Reading existing SVG via GET works and flags is_svg = true
    fs::write(
        svc.root_real_path.join("attachments").join("diagram.svg"),
        svg_bytes,
    )
    .unwrap();
    let read_svg = svc.read_image_asset("diagram.svg", "").unwrap();
    assert!(read_svg.is_svg);
    assert_eq!(read_svg.content_type, "image/svg+xml");
}

#[test]
fn natural_cmp_is_strict_total_order_on_tricky_filenames() {
    let mut names = vec![
        "01", "1", "001", "01a", "1a", "1b", "2", "10", "0", "00", "a", "A", "z", "å", "ä", "ö",
        "Å", "Ä", "Ö", "{", "|", "}", "01-test.md", "1-test.md", "2-test.md", "10-test.md",
        "Översikt.md", "Abstrakt.md",
    ];
    // Verify antisymmetry and transitivity across all triples
    for &a in &names {
        assert_eq!(natural_cmp(a, a), Ordering::Equal);
        for &b in &names {
            assert_eq!(natural_cmp(a, b), natural_cmp(b, a).reverse());
            for &c in &names {
                if natural_cmp(a, b) != Ordering::Greater
                    && natural_cmp(b, c) != Ordering::Greater
                {
                    assert_ne!(
                        natural_cmp(a, c),
                        Ordering::Greater,
                        "transitivity failed for {a:?}, {b:?}, {c:?}"
                    );
                }
            }
        }
    }
    names.sort_by(|a, b| natural_cmp(a, b));
    let pos = |s: &str| names.iter().position(|&x| x == s).unwrap();
    assert!(pos("2") < pos("10"));
    assert!(pos("z") < pos("å"));
    assert!(pos("å") < pos("ä"));
    assert!(pos("ä") < pos("ö"));
    assert!(pos("ö") < pos("{"));
}

#[test]
fn blocks_traversal_hidden_and_escaping_symlinks() {
    let (_tmp, svc) = make_service();
    let outside = TempDir::new().unwrap();
    let secret = outside.path().join("secret.md");
    fs::write(&secret, "top secret").unwrap();

    assert_eq!(svc.read_file("../secret.md").unwrap_err().status, 403);
    assert_eq!(svc.read_file(".hidden.md").unwrap_err().status, 403);
    assert_eq!(svc.read_file("/etc/passwd").unwrap_err().status, 403);

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&secret, svc.root_real_path.join("escape.md")).unwrap();
        assert_eq!(svc.read_file("escape.md").unwrap_err().status, 403);
        let idx = svc.list_index("", "attachments").unwrap();
        assert!(idx.files.is_empty());
    }
}

#[test]
fn auto_creates_missing_configured_inbox_only_on_exact_match() {
    let (_tmp, svc) = make_service();

    // Missing non-inbox dir must still return 404
    assert_eq!(
        svc.create_file_with_inbox("borttagen", "test", "", "Anteckningar/Inbox")
            .unwrap_err()
            .status,
        404
    );
    assert_eq!(
        svc.create_file_with_inbox("Anteckningar/Inbox/extra", "test", "", "Anteckningar/Inbox")
            .unwrap_err()
            .status,
        404
    );
    assert_eq!(
        svc.create_folder_with_inbox("finns-inte", "sub", "Anteckningar/Inbox")
            .unwrap_err()
            .status,
        404
    );

    // Exact match on missing configured inboxDir creates folder + file
    let file = svc
        .create_file_with_inbox("Anteckningar/Inbox", "utkast", "", "Anteckningar/Inbox")
        .unwrap();
    assert_eq!(file.path, "Anteckningar/Inbox/utkast.md");

    // Exact match on fresh nested inbox works for create_folder_with_inbox too
    let folder = svc
        .create_folder_with_inbox("ny-inkorg", "sub", "ny-inkorg")
        .unwrap();
    assert_eq!(folder.path, "ny-inkorg/sub");

    // Empty inboxDir never auto-creates
    assert_eq!(
        svc.create_file_with_inbox("saknas", "a", "", "")
            .unwrap_err()
            .status,
        404
    );
}

#[test]
fn allowlist_sorting_assets_exclusion_and_text_search_parity() {
    let (_tmp, svc) = make_service();
    fs::create_dir_all(svc.root_real_path.join("Mapp")).unwrap();
    fs::create_dir_all(svc.root_real_path.join("assets")).unwrap();
    fs::create_dir_all(svc.root_real_path.join("attachments")).unwrap();

    fs::write(svc.root_real_path.join(".DS_Store"), "junk").unwrap();
    fs::write(svc.root_real_path.join("skiss.af"), "af").unwrap();
    fs::write(svc.root_real_path.join("alfa.png"), "kanelbulle").unwrap();
    fs::write(svc.root_real_path.join("zeta.md"), "Här finns kanelbulle.\n").unwrap();
    fs::write(svc.root_real_path.join("beta.pdf"), "kanelbulle").unwrap();
    fs::write(
        svc.root_real_path.join("data.json"),
        "{\"k\":\"kanelbulle\"}\n",
    )
    .unwrap();
    fs::write(svc.root_real_path.join("app.log"), "[INFO] kanelbulle\n").unwrap();
    fs::write(svc.root_real_path.join("assets").join("ref.png"), "png").unwrap();
    // Även när en .md råkar ligga i ASSETS_DIR ska icke-.md där förbli dolda
    fs::write(
        svc.root_real_path.join("attachments").join("index.md"),
        "attachments-md",
    )
    .unwrap();
    fs::write(
        svc.root_real_path.join("attachments").join("pasted.png"),
        "png",
    )
    .unwrap();
    fs::write(
        svc.root_real_path.join("attachments").join("hemmis.txt"),
        "kanelbulle",
    )
    .unwrap();
    // Icke-UTF-8 CSV hoppas över i innehållssökning och flaggas som läsläge vid läsning
    fs::write(
        svc.root_real_path.join("win1252.csv"),
        [0x6b, 0x61, 0x6e, 0x65, 0x6c, 0x62, 0x75, 0x6c, 0x6c, 0x65, 0xe5],
    )
    .unwrap();

    let tree = svc.list_directory("", "attachments").unwrap();
    let names: Vec<&str> = tree.entries.iter().map(|e| e.name.as_str()).collect();
    assert_eq!(
        names,
        vec![
            "assets",
            "attachments",
            "Mapp",
            "zeta.md",
            "alfa.png",
            "app.log",
            "beta.pdf",
            "data.json",
            "win1252.csv",
        ]
    );

    let att_tree = svc.list_directory("attachments", "attachments").unwrap();
    assert_eq!(
        att_tree
            .entries
            .iter()
            .map(|e| e.name.as_str())
            .collect::<Vec<_>>(),
        vec!["index.md"]
    );

    let idx = svc.list_index("", "attachments").unwrap();
    assert!(idx.files.contains(&"assets/ref.png".to_string()));
    assert!(idx.files.contains(&"attachments/index.md".to_string()));
    assert!(!idx.files.contains(&"attachments/pasted.png".to_string()));
    assert!(!idx.files.contains(&"attachments/hemmis.txt".to_string()));
    assert!(!idx.files.contains(&"skiss.af".to_string()));

    let search = svc.search_content("kanelbulle", "").unwrap();
    let hit_paths: Vec<&str> = search.hits.iter().map(|h| h.path.as_str()).collect();
    assert_eq!(hit_paths, vec!["app.log", "data.json", "zeta.md"]);

    // Läsläge för .log och icke-UTF-8
    let log_res = svc.read_file("app.log").unwrap();
    assert!(log_res.read_only);
    assert!(!log_res.encoding_warning);
    assert_eq!(
        svc.save_file("app.log", "ny", Some(&log_res.etag), false)
            .unwrap_err()
            .status,
        403
    );

    let csv_res = svc.read_file("win1252.csv").unwrap();
    assert!(csv_res.read_only);
    assert!(csv_res.encoding_warning);
    assert_eq!(
        svc.save_file("win1252.csv", "ny", Some(&csv_res.etag), true)
            .unwrap_err()
            .status,
        403
    );

    // > 2 MiB textfil ger 413 file_too_large
    let big = vec![b'a'; (MAX_TEXT_FILE_BYTES as usize) + 1];
    fs::write(svc.root_real_path.join("stor.txt"), big).unwrap();
    let too_big = svc.read_file("stor.txt").unwrap_err();
    assert_eq!(too_big.status, 413);
    assert_eq!(too_big.code, "file_too_large");
}

#[test]
fn rename_locked_ext_move_trash_restore_and_allowed_path_validation() {
    let (_tmp, svc) = make_service();
    fs::create_dir_all(svc.root_real_path.join("Arkiv")).unwrap();
    fs::write(svc.root_real_path.join("bild.png"), b"png1").unwrap();
    fs::write(svc.root_real_path.join("config.yml"), b"a: 1\n").unwrap();
    fs::write(svc.root_real_path.join("rapport.pdf"), b"%PDF").unwrap();
    fs::write(svc.root_real_path.join("program.exe"), b"exe").unwrap();

    // Byte av filändelse avvisas
    assert_eq!(
        svc.rename_file("config.yml", "config.yaml")
            .unwrap_err()
            .status,
        400
    );
    assert_eq!(
        svc.rename_file("config.yml", "config.md")
            .unwrap_err()
            .status,
        400
    );

    // Döp om + flytta icke-.md
    let ren = svc.rename_file("bild.png", "skiss.png").unwrap();
    assert_eq!(ren.path, "skiss.png");
    let mov = svc.move_file("skiss.png", "Arkiv").unwrap();
    assert_eq!(mov.path, "Arkiv/skiss.png");

    // Krocksuffix före ändelsen i papperskorg och återställning
    let t1 = svc.trash_file("Arkiv/skiss.png").unwrap();
    assert_eq!(t1.trashed_path, "Arkiv/skiss.png");
    fs::write(svc.root_real_path.join("Arkiv").join("skiss.png"), b"png2").unwrap();
    let t2 = svc.trash_file("Arkiv/skiss.png").unwrap();
    assert_eq!(t2.trashed_path, "Arkiv/skiss-2.png");

    fs::write(svc.root_real_path.join("Arkiv").join("skiss.png"), b"png3").unwrap();
    let rest = svc
        .restore_trash_file("Arkiv/skiss.png", crate::settings::Language::Sv)
        .unwrap();
    assert_eq!(rest.restored_path, "Arkiv/skiss (återställd).png");

    // Släng rapport.pdf
    assert_eq!(
        svc.trash_file("rapport.pdf").unwrap().trashed_path,
        "rapport.pdf"
    );

    // Sökvägsvalidering för standardapp/Finder
    assert!(svc.resolve_existing_allowed_path("config.yml").is_ok());
    assert_eq!(
        svc.resolve_existing_allowed_path("program.exe")
            .unwrap_err()
            .status,
        400
    );
    assert_eq!(
        svc.resolve_existing_allowed_path("../outside.md")
            .unwrap_err()
            .status,
        403
    );
}

#[test]
fn pdf_asset_inline_and_50_mib_limit_parity() {
    let (_tmp, svc) = make_service();
    fs::write(svc.root_real_path.join("bok.pdf"), b"%PDF-1.7\n%%EOF\n").unwrap();
    let big_file = fs::File::create(svc.root_real_path.join("jatte.pdf")).unwrap();
    big_file.set_len((MAX_PDF_FILE_BYTES + 1) as u64).unwrap();

    let inline = svc.read_asset_with_options("bok.pdf", "", false).unwrap();
    assert!(inline.is_pdf);
    assert!(!inline.is_svg);
    assert_eq!(inline.content_type, "application/pdf");

    let too_large = svc
        .read_asset_with_options("jatte.pdf", "", false)
        .unwrap_err();
    assert_eq!(too_large.status, 413);
    assert_eq!(too_large.code, "file_too_large");

    let download = svc.read_asset_with_options("jatte.pdf", "", true).unwrap();
    assert!(download.is_pdf);
    assert_eq!(download.data.len() as u64, MAX_PDF_FILE_BYTES + 1);

    // Trasig PDF (saknar %%EOF) nekas inline men kan laddas ned
    fs::write(svc.root_real_path.join("trasig.pdf"), b"%PDF-1.4\ntruncated").unwrap();
    let corrupt = svc
        .read_asset_with_options("trasig.pdf", "", false)
        .unwrap_err();
    assert_eq!(corrupt.status, 422);
    assert_eq!(corrupt.code, "invalid_pdf");
    let corrupt_dl = svc.read_asset_with_options("trasig.pdf", "", true).unwrap();
    assert!(corrupt_dl.is_pdf);

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        fs::create_dir_all(svc.root_real_path.join("attachments")).unwrap();
        fs::write(
            svc.root_real_path.join("attachments").join("dold.txt"),
            b"hemligt ord",
        )
        .unwrap();
        symlink(
            svc.root_real_path.join("attachments").join("dold.txt"),
            svc.root_real_path.join("genvag.txt"),
        )
        .unwrap();
        let idx = svc.list_index("", "attachments").unwrap();
        assert!(!idx.files.iter().any(|f| f == "genvag.txt"));
        let search = svc
            .search_content_with_options(
                "hemligt",
                "",
                SearchContentOptions {
                    max_snippets: None,
                    context_chars: None,
                    assets_dir: Some("attachments".to_string()),
                },
            )
            .unwrap();
        assert!(search.hits.is_empty());

        fs::write(svc.root_real_path.join("binar.exe"), b"MZ").unwrap();
        symlink(
            svc.root_real_path.join("binar.exe"),
            svc.root_real_path.join("farlig.txt"),
        )
        .unwrap();
        assert_eq!(
            svc.resolve_existing_allowed_path("farlig.txt")
                .unwrap_err()
                .status,
            400
        );
    }
}

#[test]
fn excalidraw_category_rename_create_limit_and_svg_asset_parity() {
    let (_dir, svc) = make_service();

    assert_eq!(
        get_file_category("Skiss.EXCALIDRAW"),
        Some(FileCategory::Excalidraw)
    );
    assert_eq!(
        get_file_category("Skiss.EXCALIDRAW.SVG"),
        Some(FileCategory::Excalidraw)
    );
    assert_eq!(get_file_category("vanlig.SVG"), Some(FileCategory::Image));
    assert_eq!(
        get_file_category("data.json"),
        Some(FileCategory::EditableText)
    );
    assert_eq!(get_file_category(".excalidraw"), None);
    assert_eq!(get_file_category(".excalidraw.svg"), None);

    // Nyskapande blir alltid .excalidraw med giltig standard-JSON
    let c1 = svc.create_excalidraw("", None, "Flode", None, "").unwrap();
    assert_eq!(c1.name, "Flode.excalidraw");
    let parsed: Value = serde_json::from_str(&c1.content).unwrap();
    assert_eq!(parsed["type"], "excalidraw");
    assert_eq!(parsed["version"], 2);
    let c2 = svc.create_excalidraw("", None, "Flode", None, "").unwrap();
    assert_eq!(c2.name, "Flode-2.excalidraw");

    // Normalisering av Test / Test.excalidraw / Test.excalidraw.svg
    let n1 = svc.create_excalidraw("", Some("Test"), "", None, "").unwrap();
    assert_eq!(n1.name, "Test.excalidraw");
    let n_dup1 = svc
        .create_excalidraw("", Some("Test.excalidraw"), "", None, "")
        .unwrap_err();
    assert_eq!(n_dup1.status, 409);
    let n_dup2 = svc
        .create_excalidraw("", Some("Test.EXCALIDRAW.SVG"), "", None, "")
        .unwrap_err();
    assert_eq!(n_dup2.status, 409);

    // Konfliktkopia bevarar .excalidraw.svg när ext anges explicit
    let legacy_copy = svc
        .create_excalidraw_with_ext("", None, "Gammal-kopia", Some(".excalidraw.svg"), None, "")
        .unwrap();
    assert_eq!(legacy_copy.name, "Gammal-kopia.excalidraw.svg");

    // Låst ändelse för både .excalidraw och .excalidraw.svg
    for (source, bad_target) in [
        (c1.path.as_str(), "Bytt.excalidraw.svg"),
        (c1.path.as_str(), "Bytt.svg"),
        (c1.path.as_str(), "Bytt.md"),
        (c1.path.as_str(), "Bytt.json"),
        (legacy_copy.path.as_str(), "Bytt.excalidraw"),
        (legacy_copy.path.as_str(), "Bytt.svg"),
    ] {
        let bad = svc.rename_file(source, bad_target).unwrap_err();
        assert_eq!(bad.status, 400, "{source} -> {bad_target}");
        assert_eq!(bad.code, "extension_change_forbidden");
    }

    fs::write(svc.root_real_path.join("vanlig.svg"), b"<svg/>").unwrap();
    let bad_upgrade = svc
        .rename_file("vanlig.svg", "uppgraderad.excalidraw.svg")
        .unwrap_err();
    assert_eq!(bad_upgrade.status, 400);
    assert_eq!(bad_upgrade.code, "extension_change_forbidden");

    let renamed = svc.rename_file(&c1.path, "NyttFlode").unwrap();
    assert_eq!(renamed.name, "NyttFlode.excalidraw");
    let renamed_svg = svc
        .rename_file(&legacy_copy.path, "Gammal-omdopt")
        .unwrap();
    assert_eq!(renamed_svg.name, "Gammal-omdopt.excalidraw.svg");

    // 8 MiB-tak och ETag-konflikt
    let too_big = format!(
        "{{\"elements\":[\"{}\"]}}",
        "x".repeat((MAX_EXCALIDRAW_FILE_BYTES as usize) + 8)
    );
    let err_big = svc
        .save_file(&renamed.path, &too_big, Some(&renamed.etag), false)
        .unwrap_err();
    assert_eq!(err_big.status, 413);
    let err_conflict = svc
        .save_file(&renamed.path, &c1.content, Some("stale-etag"), false)
        .unwrap_err();
    assert_eq!(err_conflict.status, 409);

    // /api/asset: ren .excalidraw nekas för inline-visning (403), tillåts för download;
    // .excalidraw.svg fortsätter serveras som image/svg+xml
    let json_inline = svc
        .read_asset_with_options(&renamed.path, "", false)
        .unwrap_err();
    assert_eq!(json_inline.status, 403);
    let json_download = svc
        .read_asset_with_options(&renamed.path, "", true)
        .unwrap();
    assert!(!json_download.is_svg);
    assert_eq!(json_download.content_type, "application/json; charset=utf-8");

    let asset = svc
        .read_asset_with_options(&renamed_svg.path, "", false)
        .unwrap();
    assert!(asset.is_svg);
    assert_eq!(asset.content_type, "image/svg+xml");
}

#[test]
fn windows_safe_filenames_and_case_only_rename() {
    let tmp = tempfile::tempdir().unwrap();
    let svc = FsService::new(fs::canonicalize(tmp.path()).unwrap());

    let invalid_names = [
        "C:evil.md",
        "note:stream.md",
        "bad<name>.md",
        "bad\"quote.md",
        "bad|pipe.md",
        "bad?mark.md",
        "bad*star.md",
        "ctrl\x07char.md",
        "CON",
        "con.md",
        "NUL",
        "aux.md",
        "COM1",
        "lpt9.md",
        "trailing.",
        "trailing ",
        "trailing..md",
    ];

    for bad in invalid_names {
        let err = svc.create_file("", bad, "# test").unwrap_err();
        assert_eq!(err.status, 400, "create_file should reject {bad:?}");
        assert_eq!(err.code, "invalid_filename", "create_file code for {bad:?}");

        let ferr = svc.create_folder("", bad).unwrap_err();
        assert_eq!(ferr.status, 400, "create_folder should reject {bad:?}");
        assert_eq!(
            ferr.code, "invalid_folder_name",
            "create_folder code for {bad:?}"
        );
    }

    let err_stem_space = svc.create_file("", "trailing .md", "# test").unwrap_err();
    assert_eq!(err_stem_space.status, 400);
    assert_eq!(err_stem_space.code, "invalid_filename");

    // Valid create and case-only rename (a.md -> A.md)
    let created = svc.create_file("", "a.md", "# hello").unwrap();
    assert_eq!(created.name, "a.md");

    for bad in ["CON.md", "NUL", "bad:stream.md", "trailing.", "trailing "] {
        let rerr = svc.rename_file(&created.path, bad).unwrap_err();
        assert_eq!(rerr.status, 400, "rename_file should reject {bad:?}");
        assert_eq!(
            rerr.code, "invalid_filename",
            "rename_file code for {bad:?}"
        );
    }

    let renamed = svc.rename_file(&created.path, "A.md").unwrap();
    assert_eq!(renamed.name, "A.md");
    assert_eq!(renamed.path, "A.md");

    // Excalidraw and Kanban folder creation must also enforce Windows-safe names
    let exc_err = svc
        .create_excalidraw("", Some("CON"), "", None, "")
        .unwrap_err();
    assert_eq!(exc_err.status, 400);
    assert_eq!(exc_err.code, "invalid_filename");

    for bad_board in ["CON", "Tavla: Q1", "Board."] {
        let kb_err = svc
            .create_or_convert_kanban_board(
                bad_board,
                true,
                "attachments",
                crate::settings::Language::Sv,
            )
            .unwrap_err();
        assert_eq!(kb_err.status, 400, "kanban should reject {bad_board:?}");
        assert_eq!(kb_err.code, "invalid_folder_name");
    }
}

#[cfg(target_os = "windows")]
#[test]
fn windows_junction_escape_is_blocked() {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let root_tmp = tempfile::tempdir().unwrap();
    let outside_tmp = tempfile::tempdir().unwrap();
    fs::write(outside_tmp.path().join("secret.md"), "# secret").unwrap();

    let root_real = fs::canonicalize(root_tmp.path()).unwrap();
    let junction_path = root_real.join("escape");
    let status = std::process::Command::new("cmd.exe")
        .args(["/C", "mklink", "/J"])
        .arg(&junction_path)
        .arg(outside_tmp.path())
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .expect("mklink /J failed to spawn");
    assert!(status.success(), "mklink /J should succeed");

    let svc = FsService::new(root_real);
    let err = svc.read_file("escape/secret.md").unwrap_err();
    assert_eq!(err.status, 403);
    assert_eq!(err.code, "forbidden_path");

    // NTFS alternate data stream paths must also be rejected
    let ads_err = svc.read_file("note.md:stream.md").unwrap_err();
    assert_eq!(ads_err.status, 403);
    assert_eq!(ads_err.code, "forbidden_path");
}

#[cfg(target_os = "windows")]
#[test]
fn list_index_blocks_windows_junction_escape_and_cycle() {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let root_tmp = tempfile::tempdir().unwrap();
    let outside_tmp = tempfile::tempdir().unwrap();
    fs::write(outside_tmp.path().join("outside.md"), "# outside").unwrap();

    let root_real = fs::canonicalize(root_tmp.path()).unwrap();
    fs::create_dir_all(root_real.join("notes")).unwrap();
    fs::write(root_real.join("notes").join("ok.md"), "# ok").unwrap();

    // 1. Junction pointing outside root
    let escape_junction = root_real.join("escape");
    let s1 = std::process::Command::new("cmd.exe")
        .args(["/C", "mklink", "/J"])
        .arg(&escape_junction)
        .arg(outside_tmp.path())
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .unwrap();
    assert!(s1.success());

    // 2. Junction pointing back to root (cycle)
    let cycle_junction = root_real.join("notes").join("loop");
    let s2 = std::process::Command::new("cmd.exe")
        .args(["/C", "mklink", "/J"])
        .arg(&cycle_junction)
        .arg(&root_real)
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .unwrap();
    assert!(s2.success());

    let svc = FsService::new(root_real);
    let idx = svc.list_index("", "attachments").unwrap();
    assert_eq!(idx.files, vec!["notes/ok.md"]);
    assert_eq!(idx.dirs, vec!["notes"]);
}

#[test]
fn list_index_preserves_assets_dir_branch_visibility() {
    let root_tmp = tempfile::tempdir().unwrap();
    let root_real = fs::canonicalize(root_tmp.path()).unwrap();

    // Sibling branches inside attachments: one with deep markdown, one with only images
    fs::create_dir_all(root_real.join("attachments/with-md/deep")).unwrap();
    fs::write(root_real.join("attachments/with-md/deep/note.md"), "# note").unwrap();
    fs::write(root_real.join("attachments/with-md/pic.png"), "png").unwrap();

    fs::create_dir_all(root_real.join("attachments/only-images")).unwrap();
    fs::write(root_real.join("attachments/only-images/a.png"), "png").unwrap();
    fs::write(root_real.join("attachments/only-images/info.txt"), "txt").unwrap();

    // Regular folder with file-extension-like name
    fs::create_dir_all(root_real.join("folder.v1")).unwrap();
    fs::write(root_real.join("folder.v1/doc.md"), "# doc").unwrap();

    let svc = FsService::new(root_real);
    let idx = svc.list_index("", "attachments").unwrap();
    assert_eq!(
        idx.dirs,
        vec![
            "attachments",
            "attachments/with-md",
            "attachments/with-md/deep",
            "folder.v1"
        ]
    );
    assert_eq!(
        idx.files,
        vec!["attachments/with-md/deep/note.md", "folder.v1/doc.md"]
    );
}
