import unittest

try:
    from .pipeline_loader import (
        create_offline_model,
        create_offline_pipeline,
        resolve_lang_code,
    )
except ImportError:
    from pipeline_loader import (
        create_offline_model,
        create_offline_pipeline,
        resolve_lang_code,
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

    def test_reuses_shared_offline_model_for_brazilian_portuguese_pipeline(self):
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
        en_pipeline = create_offline_pipeline(
            counting_model,
            fake_pipeline,
            repo_id="hexgrad/Kokoro-82M",
            config_path="config.json",
            model_path="kokoro-v1_0.pth",
            lang_code="a",
            model=shared,
        )
        pt_pipeline = create_offline_pipeline(
            counting_model,
            fake_pipeline,
            repo_id="hexgrad/Kokoro-82M",
            config_path="config.json",
            model_path="kokoro-v1_0.pth",
            lang_code="p",
            model=shared,
        )

        self.assertEqual(model_creations, 1)
        self.assertIs(en_pipeline["model"], pt_pipeline["model"])
        self.assertEqual(en_pipeline["lang_code"], "a")
        self.assertEqual(pt_pipeline["lang_code"], "p")

    def test_resolves_kokoro_lang_code_from_voice_or_locale(self):
        self.assertEqual(resolve_lang_code(voice="pf_dora"), "p")
        self.assertEqual(resolve_lang_code(voice="pm_alex"), "p")
        self.assertEqual(resolve_lang_code(voice="pm_santa"), "p")
        self.assertEqual(resolve_lang_code(voice="bf_alice"), "b")
        self.assertEqual(resolve_lang_code(voice="bm_george"), "b")
        self.assertEqual(resolve_lang_code(voice="am_fenrir"), "a")
        self.assertEqual(resolve_lang_code(lang_code="pt-BR"), "p")
        self.assertEqual(resolve_lang_code(lang_code="p", voice="am_fenrir"), "p")
        self.assertEqual(resolve_lang_code(voice="unknown_voice"), "a")


if __name__ == "__main__":
    unittest.main()
