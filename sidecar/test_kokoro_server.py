import os
import tempfile
import unittest

try:
    from .pipeline_loader import (
        create_offline_model,
        create_offline_pipeline,
        resolve_lang_code,
        resolve_voice_source,
    )
except ImportError:
    from pipeline_loader import (
        create_offline_model,
        create_offline_pipeline,
        resolve_lang_code,
        resolve_voice_source,
    )


class FakeModel:
    def __init__(self, **_kwargs):
        self.training = True

    def eval(self):
        self.training = False
        return self


class PipelineInitializationTests(unittest.TestCase):
    def test_preloaded_offline_model_uses_evaluation_mode(self):
        created = {}

        def fake_pipeline(*, model, lang_code="a", **_kwargs):
            created["model"] = model
            created["lang_code"] = lang_code
            return object()

        create_offline_pipeline(
            FakeModel,
            fake_pipeline,
            repo_id="hexgrad/Kokoro-82M",
            config_path="config.json",
            model_path="kokoro-v1_0.pth",
        )

        self.assertFalse(created["model"].training)
        self.assertEqual(created["lang_code"], "a")

    def test_reuses_shared_offline_model_across_en_us_en_gb_and_pt_br_pipelines(self):
        model_creations = 0

        def counting_model(**kwargs):
            nonlocal model_creations
            model_creations += 1
            return FakeModel(**kwargs)

        created_langs = []

        def fake_pipeline(*, model, lang_code, **_kwargs):
            created_langs.append((lang_code, model))
            return {"lang_code": lang_code, "model": model}

        shared = create_offline_model(
            counting_model,
            repo_id="hexgrad/Kokoro-82M",
            config_path="config.json",
            model_path="kokoro-v1_0.pth",
        )
        en_us_pipeline = create_offline_pipeline(
            counting_model,
            fake_pipeline,
            repo_id="hexgrad/Kokoro-82M",
            config_path="config.json",
            model_path="kokoro-v1_0.pth",
            lang_code="a",
            model=shared,
        )
        en_gb_pipeline = create_offline_pipeline(
            counting_model,
            fake_pipeline,
            repo_id="hexgrad/Kokoro-82M",
            config_path="config.json",
            model_path="kokoro-v1_0.pth",
            lang_code="b",
            model=shared,
        )
        pt_br_pipeline = create_offline_pipeline(
            counting_model,
            fake_pipeline,
            repo_id="hexgrad/Kokoro-82M",
            config_path="config.json",
            model_path="kokoro-v1_0.pth",
            lang_code="p",
            model=shared,
        )

        self.assertEqual(model_creations, 1)
        self.assertFalse(shared.training)
        self.assertIs(en_us_pipeline["model"], en_gb_pipeline["model"])
        self.assertIs(en_us_pipeline["model"], pt_br_pipeline["model"])
        self.assertEqual(en_us_pipeline["lang_code"], "a")
        self.assertEqual(en_gb_pipeline["lang_code"], "b")
        self.assertEqual(pt_br_pipeline["lang_code"], "p")

    def test_resolves_kokoro_lang_code_from_voice_or_locale(self):
        self.assertEqual(resolve_lang_code(voice="am_fenrir"), "a")
        self.assertEqual(resolve_lang_code(voice="bf_alice"), "b")
        self.assertEqual(resolve_lang_code(voice="bm_george"), "b")
        self.assertEqual(resolve_lang_code(voice="pf_dora"), "p")
        self.assertEqual(resolve_lang_code(voice="pm_alex"), "p")
        self.assertEqual(resolve_lang_code(voice="pm_santa"), "p")
        self.assertEqual(resolve_lang_code(lang_code="en-US"), "a")
        self.assertEqual(resolve_lang_code(lang_code="en-GB"), "b")
        self.assertEqual(resolve_lang_code(lang_code="en_GB"), "b")
        self.assertEqual(resolve_lang_code(lang_code="pt-BR"), "p")
        self.assertEqual(resolve_lang_code(lang_code="pt_BR"), "p")
        self.assertEqual(resolve_lang_code(lang_code="p", voice="am_fenrir"), "p")
        self.assertEqual(resolve_lang_code(lang_code="", voice="pf_dora"), "p")
        self.assertEqual(resolve_lang_code(voice="unknown_voice"), "a")


class VoiceSourceResolutionTests(unittest.TestCase):
    def _create_bundled_model_dir(self, root, voice_names):
        with open(os.path.join(root, "config.json"), "w", encoding="utf-8") as handle:
            handle.write("{}")
        with open(os.path.join(root, "kokoro-v1_0.pth"), "wb") as handle:
            handle.write(b"weights")
        voices_dir = os.path.join(root, "voices")
        os.makedirs(voices_dir, exist_ok=True)
        for name in voice_names:
            with open(os.path.join(voices_dir, f"{name}.pt"), "wb") as handle:
                handle.write(b"voice")
        return voices_dir

    def test_returns_local_pt_paths_for_bundled_en_us_en_gb_and_pt_br_voices(self):
        voices = ("am_fenrir", "bf_alice", "pf_dora", "pm_alex", "pm_santa")
        with tempfile.TemporaryDirectory() as model_dir:
            voices_dir = self._create_bundled_model_dir(model_dir, voices)
            for voice in voices:
                resolved = resolve_voice_source(model_dir, voice)
                self.assertEqual(resolved, os.path.join(voices_dir, f"{voice}.pt"))

    def test_raises_file_not_found_for_missing_voice_in_bundled_offline_mode(self):
        with tempfile.TemporaryDirectory() as model_dir:
            voices_dir = self._create_bundled_model_dir(model_dir, ("am_fenrir",))
            with self.assertRaises(FileNotFoundError) as context:
                resolve_voice_source(model_dir, "pf_dora")
            self.assertIn("pf_dora", str(context.exception))
            self.assertIn(voices_dir, str(context.exception))

    def test_allows_remote_fallback_only_without_bundled_offline_weights(self):
        with tempfile.TemporaryDirectory() as model_dir:
            self.assertEqual(
                resolve_voice_source(model_dir, "pf_dora", allow_remote_fallback=True),
                "pf_dora",
            )
            with self.assertRaises(FileNotFoundError):
                resolve_voice_source(model_dir, "pf_dora", allow_remote_fallback=False)

    def test_rejects_empty_or_path_traversal_voice_names(self):
        with tempfile.TemporaryDirectory() as model_dir:
            self._create_bundled_model_dir(model_dir, ("am_fenrir",))
            for invalid in ("", "   ", "../am_fenrir", "voices/am_fenrir", ".."):
                with self.assertRaises(FileNotFoundError):
                    resolve_voice_source(model_dir, invalid)


if __name__ == "__main__":
    unittest.main()
