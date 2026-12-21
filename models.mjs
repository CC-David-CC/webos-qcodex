import {appTransport} from './app-transport.mjs';
import {catalogProfile} from './catalog-profile.mjs';
import {goalProfile} from './goal-profile.mjs';
export const MODEL = 'qwen4-llm-49-gpu';
export const profiles = new Map([
  [MODEL, 'Qwen4 · llm-49 · text and images'],
  ['nemochonk-llm-60-gpu', 'NemoChonk · llm-60 · text only'],
  ['qwen4-r730-gpu', 'Qwen4 · R730 · text only'],
]);

// Match the pinned Qwen launcher and the Nemo catalog below. A null
// effort reuses that model's default, never the previous chat's effort.
export function resumeProfile(saved) {
  if (saved===undefined) return undefined;
  if (!saved || !profiles.has(saved.model)) return null;
  const {model,effort}=saved;
  if (effort!==null && !['provider','low','high','xhigh'].includes(effort) &&
      !(effort==='none' && model!=='nemochonk-llm-60-gpu')) return null;
  return {model,effort};
}

// The immutable ARM disk contains the original launcher. Install a per-VM
// profile in private temporary storage before Bash and the warm PTY start.
// The browser and gateway independently bind every request to the selection.
export const bin = '/opt/webos-qcodex-home/bin';
export function spawnWarm(vm, options, signal) {
  return vm.spawn(bin+'/qcodex',[],{...options,signal,env:{...options.env,WEBOS_QCODEX_WARM:'1'}});
}

// Codex can close its local HTTP socket as soon as it sees a terminal SSE
// record. Let the disk helper check its done frame and exit before Codex
// sees the final blank line. A genuine disconnect still cancels the helper.
const finishResponse = String.raw`
import base64, contextlib, re
terminal = re.compile(rb'\nevent: ?(?:response\.(?:completed|incomplete|failed|cancelled)|error)(?=\r?\n)')
read_frames = guest['frames']
def frames(client, line):
    with contextlib.closing(read_frames(client, line)) as source:
        first = next(source, None)
        if first is None:
            return
        yield first
        if first.get('status') != 200:
            yield from source
            return
        tail, final = b'\n', False
        held = bytearray()
        left = guest['MAX_RESPONSE']
        for frame in source:
            guest['require'](frame.keys() == {'data'} and isinstance(frame['data'], str))
            chunk = base64.b64decode(frame['data'], validate=True)
            left -= len(chunk)
            guest['require'](0 < len(chunk) <= 8192 and left >= 0)
            if not held:
                scan = tail + chunk
                if not final and (match := terminal.search(scan)):
                    final = True
                    scan = scan[match.end():]
                if not final or (b'\n\n' not in scan and b'\n\r' not in scan):
                    tail = scan[-48:]
                    yield frame
                    continue
            held.extend(chunk)
    for offset in range(0, len(held), 8192):
        yield {'data':base64.b64encode(held[offset:offset+8192]).decode('ascii')}
guest['frames'] = frames
`;

export async function installProfile(vm, id, signal, apps=[], registrations=[]) {
  if (!profiles.has(id)) throw Error('Unknown model');
  const script = `#!/usr/bin/python3 -I
import json, os, runpy, sys, tomllib, types
main = runpy.run_path('/usr/local/bin/qcodex')['main']
guest = main.__globals__
default = guest['MODEL']
selected = ${JSON.stringify(id)}
guest['MODEL'] = selected
allowed = ${JSON.stringify([...profiles.keys()])}
# Use the signed disk's exact envelope validator with a per-call model binding.
# No process-wide switch, reserialization or second parse of image requests.
${catalogProfile(apps,registrations)}validate = guest['envelope']
def envelope(data, headers):
    body = guest['parse'](data)
    guest['require'](isinstance(body, dict) and body.get('model') in allowed)
    select_catalog(body,len(data))
    def parse(raw):
        return body if raw is data else guest['parse'](raw)
    env = dict(guest, MODEL=body['model'], parse=parse)
    return types.FunctionType(validate.__code__, env)(data, headers)
guest['envelope'] = envelope
# Keep the pinned guest's exact two-field selection contract. The extra
# profile travels once on the same verified selection, never on the list.
saved_profile = None
history = guest['history']
def selected_history(*args, **kwargs):
    global saved_profile
    value = history(*args, **kwargs)
    if len(args) == 2 and args[0] == 'select' and isinstance(value, dict) and 'profile' in value:
        profile = value.pop('profile')
        if (value.get('selected') != args[1] or not isinstance(profile, dict) or set(profile) != {'model', 'effort'} or
                profile['model'] not in allowed or
                (profile['effort'] is not None and not isinstance(profile['effort'], str))):
            sys.exit('Saved model or reasoning unavailable. Reopen qcodex, choose a starting model and clear "Use saved model and reasoning on resume".')
        saved_profile = (args[1], profile)
    return value
guest['history'] = selected_history
${finishResponse}${appTransport}original = guest['native_command']
def launch(launcher, port, home, args):
    interactive = not args or guest['resume_options'](args)
    try:
        with (home / 'config.toml').open('rb') as f:
            settings = tomllib.load(f)
    except (OSError, ValueError):
        sys.exit('Cannot read the qcodex settings in this terminal. Check config.toml.')
    use_saved = saved_profile is not None
    if use_saved:
        thread, profile = saved_profile
        if args != ['resume', thread]:
            sys.exit('This chat changed. Open it again.')
        settings = dict(settings, model=profile['model'], model_reasoning_effort=profile['effort'])
    if settings.get('model') not in allowed:
        sys.exit('Unsupported qcodex model in this terminal. Check config.toml.')
    if interactive:
        guest['MODEL'] = settings['model']
    resolve = launcher.resolved_models
    catalog = launcher.catalog_payload
    chosen = {}
    def models(registry, **kwargs):
        base, = (m for m in resolve(registry, selected=default) if m['id'] == default)
        entries = []
        for key in allowed:
            model = dict(base, id=key, label=key, input_modalities=['text','image'] if key==default else ['text'],
                         context_window=400000, max_context_window=400000, auto_compact_token_limit=320000,
                         max_output_tokens=400000)
            if key == 'qwen4-r730-gpu':
                model['description'] = 'Tesla P4 · 3 slots · text only'
            if key == 'nemochonk-llm-60-gpu':
                model.update(description='RTX PRO 6000 · 1 slot · text only',
                             thinking_mode='low', reasoning_budget=None,
                             thinking=dict(budget_range=None, modes={v:dict(parameters=dict(reasoning_effort=v),
                                 description='Max (NemoChonk)' if v=='xhigh' else 'Reasoning effort '+v)
                                 for v in ('low','high','xhigh')}))
            if key == settings['model']:
                chosen.update(model)
            entries.append(model)
        launcher.catalog_payload = lambda _: catalog(entries)
        return entries
    launcher.resolved_models = models
    argv = original(launcher, port, home, args)
    levels = launcher.thinking.selectors(chosen)
    effort = settings.get('model_reasoning_effort')
    if effort is not None and not any(item['effort'] == effort for item in levels):
        sys.exit('Unsupported qcodex reasoning effort for this model. Check config.toml.')
    if interactive:
        # Verify the pinned launcher's exact model and effort arguments.
        # Leave the provider, catalog, resume ID and exec commands intact.
        default_effort = launcher.thinking.encode(*launcher.thinking.effective(chosen))
        expected = ['-c', 'model=' + json.dumps(chosen['id']), '-m', chosen['id'],
                    '-c', 'model_reasoning_effort=' + json.dumps(default_effort)]
        start = argv.index('-m') - 2 if '-m' in argv else -1
        if start < 0 or argv[start:start+len(expected)] != expected:
            sys.exit('Unexpected qcodex launcher settings. Reopen the terminal.')
        if use_saved:
            # Scope the override to this invocation. Do not rewrite the
            # terminal's config.toml or inherit settings from a different chat.
            if effort is not None:
                argv[start+len(expected)-1] = 'model_reasoning_effort=' + json.dumps(effort)
        else:
            del argv[start:start+len(expected)]
        # Retire the two deprecated -c options only when the guest home
        # already has both values. Keep explicit policy in an older or
        # edited home. Never filter literal prompt text or exec arguments.
        defaults = ['-c', 'web_search="disabled"', '-c', 'show_raw_agent_reasoning=true',
                    '-c', 'hide_agent_reasoning=false', '-c', 'model_reasoning_summary="none"']
        if (settings.get('web_search') == 'disabled' and settings.get('model_reasoning_summary') == 'none'
                and start >= len(defaults) and argv[start-len(defaults):start] == defaults):
            argv[start-len(defaults):start] = defaults[2:-2]
    # A fresh, unnamed session emits its thread ID only after configuration.
    # warm.mjs consumes this terminal title before forwarding screen output.
    if not sys.argv[1:] and os.environ.get('WEBOS_QCODEX_WARM') == '1':
        argv.extend(['-c', 'tui.terminal_title=["activity","thread-title","project-name"]'])
    attach_apps(argv,settings)
    return argv
${goalProfile}
try:
    sys.exit(main(sys.argv[1:]))
except KeyboardInterrupt:
    sys.exit(130)
finally:
    detach_apps()
`;
  const result = await vm.exec('/bin/bash', ['-c',
    'umask 077; /bin/mkdir -p "$1" && printf "%s" "$2" > "$1/qcodex" && /bin/chmod 700 "$1/qcodex"',
    'profile',bin,script], {cwd:'/workspace',signal});
  if (result.exitCode !== 0) throw Error('Model initialization failed');
}
