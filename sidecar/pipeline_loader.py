SUPPORTED_LANG_CODES = frozenset({"a", "b", "e", "f", "h", "i", "j", "p", "z"})


def resolve_lang_code(voice=None, lang_code=None):
    """Resolve the Kokoro G2P language code from an explicit code or voice prefix.

    Voices follow the `<lang><gender>_<name>` convention (for example `am_fenrir` -> `a`,
    `bf_alice` -> `b`, `pf_dora` -> `p` for Brazilian Portuguese).
    """
    if isinstance(lang_code, str):
        normalized = lang_code.strip().lower()
        if normalized in SUPPORTED_LANG_CODES:
            return normalized
        if normalized.startswith("pt"):
            return "p"
        if normalized.startswith("en-gb") or normalized.startswith("en_gb"):
            return "b"
        if normalized.startswith("en"):
            return "a"

    if isinstance(voice, str):
        cleaned = voice.strip().lower()
        if len(cleaned) >= 3 and cleaned[2] == "_" and cleaned[0] in SUPPORTED_LANG_CODES:
            return cleaned[0]

    return "a"


def create_offline_model(
    model_class,
    *,
    repo_id,
    config_path,
    model_path,
):
    """Load the shared Kokoro neural weights in evaluation mode."""
    # KPipeline only calls eval() when it constructs the model itself. The app
    # passes a preloaded model, so disable training-time dropout explicitly.
    return model_class(
        repo_id=repo_id,
        config=config_path,
        model=model_path,
    ).eval()


def create_offline_pipeline(
    model_class,
    pipeline_class,
    *,
    repo_id,
    config_path,
    model_path,
    lang_code="a",
    model=None,
):
    """Build an offline Kokoro pipeline with inference-only model behavior."""
    resolved_lang = resolve_lang_code(lang_code=lang_code)
    if model is None:
        model = create_offline_model(
            model_class,
            repo_id=repo_id,
            config_path=config_path,
            model_path=model_path,
        )
    return pipeline_class(lang_code=resolved_lang, repo_id=repo_id, model=model)
