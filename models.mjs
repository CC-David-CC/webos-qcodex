export const MODEL = 'qwen4-llm-49-gpu';
export const profiles = new Map([
  [MODEL, 'Qwen4 · llm-49 · text and images'],
  ['nemochonk-llm-60-gpu', 'NemoChonk · llm-60 · text only'],
  ['qwen4-r730-gpu', 'Qwen4 · R730 · text only'],
]);

// The immutable ARM disk contains the original launcher. Install a per-VM
// profile in private temporary storage before Bash and the warm PTY start.
// The browser and gateway independently bind every request to the selection.
export const bin = '/opt/webos-qcodex-home/bin';
export async function installProfile(vm, id, signal) {
  if (!profiles.has(id)) throw Error('Unknown model');
  if (id === MODEL) return;
  const script = `#!/usr/bin/python3 -I
import runpy, sys
main = runpy.run_path('/usr/local/bin/qcodex')['main']
guest = main.__globals__
default = guest['MODEL']
selected = ${JSON.stringify(id)}
guest['MODEL'] = selected
original = guest['native_command']
def launch(launcher, *args):
    resolve = launcher.resolved_models
    def models(registry, **kwargs):
        model, = (m.copy() for m in resolve(registry, selected=default) if m['id'] == default)
        model.update(id=selected, label=selected, input_modalities=['text'])
        if selected == 'nemochonk-llm-60-gpu':
            model.update(context_window=65536, max_context_window=65536,
                         auto_compact_token_limit=52428, max_output_tokens=8192,
                         thinking_mode='low', reasoning_budget=None,
                         thinking=dict(budget_range=None, modes={v:dict(parameters=dict(reasoning_effort=v),
                             description='Reasoning effort '+v) for v in ('low','high','xhigh')}))
        return [model]
    launcher.resolved_models = models
    return original(launcher, *args)
guest['native_command'] = launch
try:
    sys.exit(main(sys.argv[1:]))
except KeyboardInterrupt:
    sys.exit(130)
`;
  const result = await vm.exec('/bin/bash', ['-c',
    'umask 077; /bin/mkdir -p "$1" && printf "%s" "$2" > "$1/qcodex" && /bin/chmod 700 "$1/qcodex"',
    'profile',bin,script], {cwd:'/workspace',signal});
  if (result.exitCode !== 0) throw Error('Model initialization failed');
}
