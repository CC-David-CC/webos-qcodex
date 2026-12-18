import {workspaceFs} from '../terminal-arm64/workspace.mjs';

// A single device mounted at /workspace, independently of the shell's
// current directory. WebOS owns path validation, permission and version checks.
// Remember reads so an external save cannot be silently lost on a later
// open-for-write, rename or remove in this VM.
export function projectFs(home, {valid, signal, changed = () => {}, notifyError}) {
  const revisions = new Map();
  const stale = () => Object.assign(new Error('A file changed outside qcodex. Reopen the app to use its new contents.'), {code:'ESTALE'});
  const check = () => {
    if (!valid()) throw stale();
  };
  function remember(path, revision) {
    check();
    if (revisions.has(path) && revisions.get(path) !== revision) throw stale();
    revisions.set(path, revision);
  }
  const device = workspaceFs({
    list: path => home.list(path),
    async read(path) {
      const result = await home.read(path);
      remember(path, result.sha256);
      return result;
    },
    async version(path) {
      const result = await home.version(path);
      remember(path, result.sha256);
      return result;
    },
    async write(path, data, revision) {
      check();
      if (revision === null ? revisions.has(path) : revisions.get(path) !== revision) throw stale();
      const result = await home.write(path, data, revision);
      check();
      revisions.set(path, result.sha256);
      changed(path);
      return result;
    },
    async mkdir(path) {
      await home.mkdir(path);
      check();
      changed(path);
    },
    async remove(path, revision) {
      if (!revision || revisions.get(path) !== revision) throw stale();
      await home.remove(path, revision);
      check();
      revisions.delete(path);
      changed(path);
    },
    async rmdir(path) {
      await home.rmdir(path);
      check();
      changed(path);
    },
    async rename(from, to, revision) {
      if (!revision || revisions.get(from) !== revision || revisions.has(to)) throw stale();
      await home.rename(from, to, revision);
      check();
      revisions.delete(from);
      revisions.set(to, revision);
      changed(to);
    },
  }, {valid, signal, notifyError});
  return {
    ...device,
    async create(path) {
      check();
      return device.create(path);
    },
  };
}
