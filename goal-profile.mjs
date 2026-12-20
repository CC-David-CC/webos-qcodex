// This runs in the signed guest's private Python profile, never on the
// account server. Only one verified native row crosses the history bridge.
export const goalProfile = String.raw`
import sqlite3, subprocess, threading, time
from contextlib import closing

require = guest['require']
goal_file = 'goals_1.sqlite'
goal_columns = ('thread_id','goal_id','objective','status','token_budget','tokens_used',
                'time_used_seconds','created_at_ms','updated_at_ms')
goal_fields = ('threadId','goalId','objective','status','tokenBudget','tokensUsed',
               'timeUsedSeconds','createdAtMs','updatedAtMs')
goal_statuses = ('active','paused','blocked','usage_limited','budget_limited','complete')
# SHA-384 checksums of codex-rs/state/goals_migrations from the guest lock.
goal_migrations = [
    (1,1,'8CE6280244A0B4B39C7C37C7F67AFF1670EC963D2401CDF2ABCFEA9904102DB6CD99B7BEDF366267791A45EB12F17713'),
    (2,1,'F3FF7DE2FD89914820BEF371081E885FD17DF18A6FBDC432399A83255A8A01AA32FB7EEA5E4DE21A17BDA3DA16C49584'),
]
goal_errors = (OSError, ValueError, TypeError, RecursionError, sqlite3.Error, subprocess.SubprocessError)

def goal_id(value):
    return isinstance(value, str) and guest['uuid_hint'](value) == value

def goal_row(thread, value):
    require(isinstance(value, dict) and set(value) == set(goal_fields))
    require(goal_id(thread) and thread == value['threadId'] and goal_id(value['goalId']))
    objective = value['objective']
    require(isinstance(objective, str) and objective.strip() and len(objective) <= 4000
            and '\0' not in objective and value['status'] in goal_statuses)
    objective.encode('utf-8')
    row = [value[k] for k in goal_fields[:4]]
    for key in goal_fields[4:]:
        item = value[key]
        if key == 'tokenBudget' and item is None:
            row.append(None)
        else:
            require(isinstance(item, str) and re.fullmatch(r'0|[1-9][0-9]{0,18}', item)
                    and (1 if key == 'tokenBudget' else 0) <= int(item) < 2**63)
            row.append(int(item))
    return tuple(row)

def goal_paths():
    found = False
    for suffix in ('','-wal','-shm','-journal'):
        try:
            fd = guest['index_file'](goal_file+suffix, os.O_RDONLY)
        except FileNotFoundError:
            continue
        else:
            os.close(fd)
            if not suffix:
                found = True
    return found

def goal_db(write=False):
    require(goal_paths())
    path = (guest['HOME']/goal_file).as_uri()
    db = sqlite3.connect(path+('?mode=rw' if write else '?mode=ro'),uri=True,timeout=1)
    try:
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
        require(db.execute('SELECT version,success,hex(checksum) FROM _sqlx_migrations ORDER BY version').fetchall()
                == goal_migrations)
        require(not db.execute("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger','view')").fetchone())
        require(tuple(c[1] for c in db.execute('PRAGMA table_info(thread_goals)')) == goal_columns)
        return db
    except BaseException:
        db.close()
        raise

def goal_open(thread):
    info = guest['history']('goal-open', thread)
    require(isinstance(info, dict) and info.keys() == {'ticket','goal','unavailable'}
            and goal_id(info['ticket']) and info['unavailable'] in (None,'interrupted','legacy'))
    if info['goal'] is not None:
        require(info['unavailable'] is None)
        goal_row(thread, info['goal'])
    return info

def restore_goal(thread, value, argv):
    if not goal_paths():
        if value is None:
            return
        # Let the pinned CLI create its own schema. No thread/start, turn,
        # goal/set, user input or project path goes to the metadata process.
        config = [part for i,key in enumerate(argv) if key == '-c' for part in argv[i:i+2]]
        init = dict(id=1,method='initialize',params=dict(clientInfo=dict(name='webos',version='1')))
        ready = dict(method='initialized',params=None)
        home = str(guest['HOME'])
        env = dict(HOME=home,CODEX_HOME=home,PATH='/usr/local/bin:/usr/bin:/bin',LANG='C.UTF-8',
                   SHELL='/bin/bash',QCODEX_LOCAL_TOKEN=guest['PLACEHOLDER'])
        subprocess.run([guest['BINARY'],*config,'app-server','--stdio'],env=env,timeout=120,check=True,
                       input=(json.dumps(init)+'\n'+json.dumps(ready)+'\n').encode(),
                       stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    with closing(goal_db(True)) as db, db:
        db.execute('DELETE FROM thread_goal_continuation_deferrals WHERE thread_id=?',(thread,))
        db.execute('DELETE FROM thread_goals WHERE thread_id=?',(thread,))
        if value is not None:
            if value['status'] == 'active':
                value = dict(value, status='paused')
            db.execute('INSERT INTO thread_goals VALUES (?,?,?,?,?,?,?,?,?)', goal_row(thread,value))
    return value

def goal_read(db, thread):
    row = db.execute('SELECT * FROM thread_goals WHERE thread_id=?',(thread,)).fetchone()
    if not row:
        return None
    value = {field:str(item) if type(item) is int else item for field,item in zip(goal_fields,row)}
    require(goal_row(thread,value) == row)
    return value

class Goals:
    def __init__(self, thread, argv):
        self.lock = threading.Lock()
        self.thread = thread
        self.ticket = self.saved = None
        self.known = set()
        self.bound = False
        self.checked = 0
        self.pending = None
        if thread:
            info = goal_open(thread)
            self.ticket = info['ticket']
            self.saved = restore_goal(thread,info['goal'],argv)
            self.bound = self.saved is not None
            if self.saved and self.saved['status'] in ('paused','blocked','usage_limited'):
                # 0.179 shows a default-active confirmation on quiet resume.
                # Its startup gate distinguishes None from Some(""), while
                # create_initial_user_message("", []) yields no message. Use
                # a literal empty argv entry, never a keypress or prompt text.
                require(argv[-2:] == ['resume',thread])
                argv.append('')
            if info['unavailable']:
                print('The chat is available, but it has no confirmed goal checkpoint. Start a new goal if needed.',flush=True)
            elif self.saved and self.saved['status'] == 'paused':
                print('Restored a paused goal. Use /goal resume when ready.',flush=True)
        elif goal_paths():
            # Ignore previously opened conversations in this VM.
            with closing(goal_db()) as db:
                self.known = self.threads(db)

    @staticmethod
    def threads(db):
        rows = db.execute('SELECT thread_id FROM thread_goals LIMIT 4097').fetchall()
        require(len(rows) <= 4096)
        return {r[0] for r in rows}

    def sample(self, force=False):
        with self.lock:
            if self.pending is not None:
                self.commit()
            if not goal_paths():
                require(not self.bound)  # A missing or busy database is never a clear.
                return
            with closing(goal_db()) as db:
                thread = self.thread
                if not thread:
                    fresh = self.threads(db) - self.known
                    if not fresh:
                        return
                    require(len(fresh) == 1)
                    thread, = fresh
                    require(goal_id(thread))
                current = goal_read(db,thread)
            if not self.thread:
                info = goal_open(thread)
                require(info['goal'] is None and info['unavailable'] is None)
                self.thread, self.ticket = thread, info['ticket']
            # The host may see a typed user.goal record just after SQLite
            # commits. Recheck that boundary, without periodic account writes.
            now = time.monotonic()
            if current == self.saved and (not self.bound or (not force and now-self.checked < 2)):
                return
            self.pending = dict(ticket=self.ticket,goal=current)
            self.commit()

    def commit(self):
        body = json.dumps(self.pending,ensure_ascii=False,separators=(',',':'))
        ack = guest['history']('goal-write',self.thread,data=body.encode()+b'\n')
        if ack == dict(ticket=self.ticket,pending=True):
            # Await the row change or its ordered update event. Do not let
            # a model request through an unresolved user mutation.
            self.pending = None
            self.checked = 0
            raise ValueError('Goal update is still pending.')
        require(isinstance(ack,dict) and ack.keys() == {'ticket'} and goal_id(ack['ticket']))
        self.saved, self.ticket = self.pending['goal'], ack['ticket']
        self.checked, self.bound, self.pending = time.monotonic(), True, None

goal_launch = None
goal_sync = None
def goal_command(launcher, port, home, args):
    global goal_launch
    argv = launch(launcher,port,home,args)
    goal_launch = (args[1] if guest['resume_options'](args) and len(args)==2 and goal_id(args[1]) else None, argv)
    return argv
guest['native_command'] = goal_command

class GoalNameSync(guest['NameSync']):
    def __init__(self):
        global goal_sync
        try:
            goal_sync = self.goals = Goals(*goal_launch)
        except goal_errors:
            sys.exit('Could not verify this conversation’s goal state. Reopen the saved chat.')
        self.goal_error = False
        super().__init__()

    def poll(self, initial=False):
        super().poll(initial)
        if not initial:
            try:
                self.goals.sample(force=self.done.is_set())
                self.goal_error = False
            except goal_errors:
                self.goal_error = True

    def close(self):
        super().close()
        if self.goal_error:
            print('Could not confirm the saved goal. Reopen the saved chat before continuing.',file=sys.stderr)
guest['NameSync'] = GoalNameSync

# Serialize an activation with background observations before forwarding
# a request. In particular a losing /goal resume must not start inference.
def goal_envelope(data, headers):
    line = envelope(data,headers)
    if goal_sync is not None:
        try:
            goal_sync.sample(force=True)
        except goal_errors:
            raise ValueError('Could not confirm this goal revision.') from None
    return line
guest['envelope'] = goal_envelope
`;
