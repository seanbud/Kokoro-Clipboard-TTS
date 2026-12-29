import os

SUPPORTED_LANG_CODES = frozenset({"a", "b", "e", "f", "h", "i", "j", "p", "z"})


def has_bundled_model(model_dir):
    """Return True when bundled Kokoro weights and config exist locally."""
    config_path = os.path.join(model_dir, "config.json")
    model_path = os.path.join(model_dir, "kokoro-v1_0.pth")
    return os.path.isfile(config_path) and os.path.isfile(model_path)


def resolve_voice_source(model_dir, voice, *, allow_remote_fallback=True):
    """Resolve a Kokoro voice ID to a local bundled `.pt` file when offline.

    When `model_dir` contains bundled model weights (`config.json` and
    `kokoro-v1_0.pth`) and a `voices/` directory, missing `.pt` files raise
    `FileNotFoundError` instead of silently falling back to a Hugging Face
    network download. Outside bundled offline mode, `allow_remote_fallback=True`
    returns the raw voice ID so development runs without bundled weights can
    still load voices from Hugging Face.
    """
    voice_name = str(voice or "").strip()
    if not voice_name:
        raise FileNotFoundError("Voice name must not be empty")
    if (
        voice_name in {".", ".."}
        or "/" in voice_name
        or "\\" in voice_name
        or os.path.basename(voice_name) != voice_name
    ):
        raise FileNotFoundError(f"Invalid voice identifier '{voice_name}'")

    voices_dir = os.path.join(model_dir, "voices")
    bundled_voice = os.path.join(voices_dir, f"{voice_name}.pt")
    if os.path.isfile(bundled_voice):
        return bundled_voice

    bundled_offline = has_bundled_model(model_dir) and os.path.isdir(voices_dir)
    if bundled_offline or not allow_remote_fallback:
        raise FileNotFoundError(
            f"Bundled voice '{voice_name}' not found in {voices_dir}"
        )

    return voice_name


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
