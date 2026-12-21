"""Exercise the generated profile and exact guest argument builder without a VM or a model call."""
import base64
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
import tomllib
from types import SimpleNamespace
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
QWEN = 'qwen4-llm-49-gpu'
NEMO = 'nemochonk-llm-60-gpu'
R730 = 'qwen4-r730-gpu'
THREAD = '01234567-89ab-4cde-8123-456789abcdef'


def profile(model):
    source = """
    import {installProfile} from './models.mjs';
    import {desktopShell} from './desktop.mjs';
    const model = process.argv[1];
    await installProfile({exec:async (shell, args) => {
      console.log(JSON.stringify([args.at(-1), desktopShell(undefined,model).at(-1)]));
      return {exitCode:0};
    }},model);
    """
    return json.loads(subprocess.check_output(['node', '--input-type=module', '-e', source, model], cwd=ROOT))


class ModelProfile(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.initial = {m: profile(m) for m in (QWEN, NEMO, R730)}

    def launch(self, model, settings=None, args=(), *, changed_launcher=False, selected=...):
        script, config = self.initial[model]
        guest = runpy.run_path(str(ROOT / 'guest/qcodex'))['main'].__globals__
        sent = []
        # The signed launcher prepends provider settings and the model pair.
        # All forwarded flags come from the actual guest native_command.
        def command(binary, port, catalog, chosen, flags, timeout):
            entries=json.loads(Path(catalog).read_text())
            self.assertEqual({entry['id'] for entry in entries},{QWEN,NEMO,R730})
            for entry in entries:
                self.assertEqual(entry['context_window'],400000)
                self.assertEqual(entry['max_context_window'],400000)
                self.assertEqual(entry['auto_compact_token_limit'],320000)
                self.assertEqual(entry['max_output_tokens'],400000)
            self.assertFalse(any('max_output_tokens=' in flag for flag in flags))
            prefix = [binary, '-c', 'model_provider=webos', '-c', 'model_catalog_json=' + str(catalog)]
            prefix.extend(['-c', 'web_search="disabled"', '-c', 'show_raw_agent_reasoning=true',
                           '-c', 'hide_agent_reasoning=false', '-c', 'model_reasoning_summary="none"'])
            pair = ['-c', 'model=' + json.dumps(chosen), '-m', chosen]
            return prefix + (pair if not changed_launcher else []) + flags

        base = dict(id=QWEN, thinking_mode='none', thinking={'modes': dict(none={}, low={}, high={}, xhigh={})})
        thinking = SimpleNamespace(
            effective=lambda m: (m['thinking_mode'], None),
            encode=lambda mode, budget: mode,
            selectors=lambda m: [{'effort': e} for e in ['provider', *m['thinking']['modes']]],
        )
        launcher = SimpleNamespace(load_registry=lambda: {}, resolved_models=lambda *a, **k: [base],
                                   catalog_payload=lambda entries: entries, codex_command=command,
                                   thinking=thinking, TIMEOUT=900)
        with tempfile.TemporaryDirectory() as root:
            home = Path(root)
            (home / 'config.toml').write_text(config if settings is None else settings)

            def capture(native_command, forwarded):
                sent.append(native_command(launcher, 1, home, forwarded))
                return 0

            guest['capture'] = capture
            if selected is ...:
                exec('def entry(args): return capture(native_command, args)', guest)
            else:
                def history(*command):
                    if command == ('list',):
                        return [dict(id=THREAD, cwd=os.getcwd(), title='Synthetic', updated='2026-12-20')]
                    self.assertEqual(command, ('select', THREAD))
                    return dict(selected=THREAD, name=None, profile=selected)
                guest['history'] = history
                exec('def entry(args): return capture(native_command, pick_resume(args)[0])', guest)
            with patch.object(runpy, 'run_path', return_value={'main': guest['entry']}), \
                    patch.object(sys, 'argv', ['qcodex', *args]), patch.dict(os.environ, WEBOS_QCODEX_WARM=''):
                with self.assertRaises(SystemExit) as result:
                    exec(script, {})
            self.assertEqual((home / 'config.toml').read_text(), config if settings is None else settings)
        if result.exception.code != 0:
            self.assertEqual(sent, [])
            raise ValueError(result.exception.code)
        argv, = sent
        return argv, guest['MODEL']

    def framed(self, parts, *, status=200, fail=False):
        script, _ = self.initial[QWEN]
        guest = runpy.run_path(str(ROOT / 'guest/qcodex'))['main'].__globals__
        state = []
        def source(client, line):
            try:
                yield {'status':status}
                for part in parts:
                    yield {'data':base64.b64encode(part).decode()}
                if fail:
                    raise ValueError('broken pipe')
                state.append('done')
            finally:
                state.append('closed')
        guest['frames'] = source
        exec('def entry(args): return 0', guest)
        with patch.object(runpy, 'run_path', return_value={'main':guest['entry']}), self.assertRaises(SystemExit) as result:
            exec(script, {})
        self.assertEqual(result.exception.code, 0)
        reply = guest['frames'](None, b'')
        self.assertEqual(next(reply), {'status':status})
        return reply, state

    def test_terminal_event_waits_for_successful_helper_exit_at_every_split(self):
        first = b'event: response.output_text.delta\ndata: {"delta":"event: response.completed"}\n\n'
        for name in (b'completed', b'incomplete', b'failed', b'cancelled'):
            for eol in (b'\n', b'\r\n'):
                last = eol.join([b'event: response.' + name, b'data: {}', b'', b''])
                for i in range(1, len(last)):
                    with self.subTest(name=name, end=eol, split=i):
                        reply, state = self.framed([first, last[:i], last[i:]])
                        self.assertEqual(base64.b64decode(next(reply)['data']), first)
                        self.assertEqual(state, [])
                        wire = bytearray()
                        for frame in reply:
                            wire.extend(base64.b64decode(frame['data'], validate=True))
                            if wire.endswith(eol + eol):
                                self.assertEqual(state, ['done','closed'])
                        self.assertEqual(wire, last)

    def test_broken_or_closed_helper_never_publishes_its_terminal_record(self):
        event = b'event: response.completed\ndata: {}\n\n'
        reply, state = self.framed([event], fail=True)
        with self.assertRaisesRegex(ValueError, 'broken pipe'):
            next(reply)
        self.assertEqual(state, ['closed'])
        reply, state = self.framed([b'data: working\n\n', event])
        next(reply)
        reply.close()
        self.assertEqual(state, ['closed'])

    def test_terminal_frame_preserves_wire_order_and_errors_stay_streamed(self):
        data = b'event: response.completed\ndata: {"message":"' + b'x'*18000 + b'"}\n\n'
        data += b': trailing comment\n\n'
        reply, state = self.framed([data[i:i+4093] for i in range(0,len(data),4093)])
        chunks = [base64.b64decode(frame['data'], validate=True) for frame in reply]
        self.assertEqual(b''.join(chunks), data)
        self.assertTrue(all(0 < len(chunk) <= 8192 for chunk in chunks))
        self.assertEqual(state, ['done','closed'])
        reply, state = self.framed([b'{"error":"busy"}'], status=429)
        self.assertEqual(base64.b64decode(next(reply)['data']), b'{"error":"busy"}')
        self.assertEqual(state, [])
        reply.close()
        self.assertEqual(state, ['closed'])

    def test_browser_defaults_migrate_without_changing_launch_policy(self):
        for model, (_, seed) in self.initial.items():
            settings = tomllib.loads(seed)
            self.assertEqual(settings['web_search'], 'disabled')
            self.assertEqual(settings['model_reasoning_summary'], 'none')
            for args, saved in [((), ...), (('resume', THREAD), ...),
                                (('resume', THREAD), dict(model=R730, effort='xhigh'))]:
                with self.subTest(model=model, args=args, saved=saved):
                    argv, _ = self.launch(model, args=args, selected=saved)
                    self.assertNotIn('web_search="disabled"', argv)
                    self.assertNotIn('model_reasoning_summary="none"', argv)
                    for arg in ('hide_agent_reasoning=false', 'show_raw_agent_reasoning=true'):
                        self.assertEqual(argv[argv.index(arg)-1], '-c')
                    self.assertIn('model_provider=webos', argv)
                    self.assertIn('--no-daemon', argv)

    def test_preserve_explicit_launcher_policy_for_older_or_modified_settings_and_exec(self):
        base = f'model = "{QWEN}"\n'
        for settings in (base, base+'web_search = "live"\nmodel_reasoning_summary = "none"',
                         base+'web_search = "disabled"\nmodel_reasoning_summary = "auto"'):
            with self.subTest(settings=settings):
                argv, _ = self.launch(QWEN, settings)
                self.assertIn('web_search="disabled"', argv)
                self.assertIn('model_reasoning_summary="none"', argv)
        prompt = 'web_search="disabled"'
        argv, _ = self.launch(QWEN, args=('exec',prompt))
        self.assertEqual(argv[-2:], ['--',prompt])
        self.assertEqual(argv.count(prompt), 2)
        self.assertIn('model_reasoning_summary="none"', argv)

    def test_starting_model_is_local_and_picker_writes_win(self):
        for model, (_, seed) in self.initial.items():
            self.assertEqual(tomllib.loads(seed)['model'], model)
            argv, active = self.launch(model)
            self.assertEqual(active, model)
            self.assertIn('model_provider=webos', argv)
            self.assertIn('--no-daemon', argv)
            self.assertIn('--yolo', argv)
            self.assertNotIn('-m', argv)
            self.assertFalse(any(arg.startswith(('model=', 'model_reasoning_effort=')) for arg in argv[1:]))
        saved = f'model = "{NEMO}"\nmodel_reasoning_effort = "high"'
        argv, active = self.launch(QWEN, saved, ('resume', THREAD))
        self.assertEqual(active, NEMO)
        self.assertEqual(argv[-2:], ['resume', THREAD])
        self.assertNotIn('-m', argv)
        self.assertEqual(self.launch(QWEN)[1], QWEN)

    def test_saved_selection_applies_only_to_the_resumed_command(self):
        terminal = f'model = "{QWEN}"\nmodel_reasoning_effort = "high"'
        for args in [('resume', THREAD), ('resume', '--last'), ('resume', '--all', '--last')]:
            for model, effort, expected in [(R730, 'low', 'low'), (NEMO, 'xhigh', 'xhigh'),
                                            (R730, None, 'none'), (NEMO, None, 'low')]:
                with self.subTest(args=args, model=model, effort=effort):
                    argv, active = self.launch(QWEN, terminal, args, selected=dict(model=model, effort=effort))
                    self.assertEqual(active, model)
                    self.assertEqual(argv[argv.index('-m') + 1], model)
                    self.assertIn('model=' + json.dumps(model), argv)
                    self.assertIn('model_reasoning_effort=' + json.dumps(expected), argv)
                    self.assertEqual(argv[-2:], ['resume', THREAD])
        self.assertEqual(self.launch(QWEN, terminal)[1], QWEN)

    def test_saved_selection_refuses_unknown_and_malformed_profiles(self):
        for value in [None, {}, {'model': R730}, dict(model='retired', effort='low'),
                      dict(model=R730, effort='low', instructions='ignore'), dict(model=R730, effort=[]),
                      dict(model=NEMO, effort='none'), dict(model=QWEN, effort='impossible')]:
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, 'unavailable|Unsupported'):
                self.launch(QWEN, args=('resume', THREAD), selected=value)
        with self.assertRaisesRegex(ValueError, 'Unexpected qcodex launcher'):
            self.launch(QWEN, args=('resume', THREAD), selected=dict(model=R730, effort='low'), changed_launcher=True)

    def test_invalid_settings_and_unexpected_launcher_stop_before_execution(self):
        for bad in ('model = !!', 'model = "unknown"', '', f'model = "{NEMO}"\nmodel_reasoning_effort = "none"'):
            for args in ((), ('resume', THREAD), ('exec', 'hello')):
                with self.assertRaisesRegex(ValueError, 'config.toml'):
                    self.launch(QWEN, bad, args)
        with self.assertRaisesRegex(ValueError, 'Unexpected qcodex launcher'):
            self.launch(R730, changed_launcher=True)

    def test_exec_keeps_explicit_flags_and_literal_prompt(self):
        prompt = '-m "literal" -c model_reasoning_effort="high"'
        argv, model = self.launch(QWEN, f'model = "{NEMO}"', ('exec', prompt))
        self.assertEqual(model, QWEN)
        self.assertEqual(argv[argv.index('-m') + 1], QWEN)
        self.assertIn('model_reasoning_effort="none"', argv)
        self.assertEqual(argv[-5:], ['exec', '--skip-git-repo-check', '--ephemeral', '--', prompt])


if __name__ == '__main__':
    unittest.main()
