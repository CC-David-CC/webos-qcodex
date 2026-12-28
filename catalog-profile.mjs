// The ARM guest sees every registered tool. Choose what appears in one
// model request before its normal validation, serialization and signature.
// No workspace content or model-provided string can register a provider.
export function catalogProfile(apps=[],registrations=[]) {
  const titles=apps.map(({id,name})=>[id,name]);
  const totals=registrations.map(({app,tools})=>[app,tools.length]);
  const literal=pairs=>JSON.stringify(JSON.stringify(pairs));
  return 'app_titles = dict(json.loads('+literal(titles)+'))\n'+
    'catalog_expected = dict(json.loads('+literal(totals)+'))\n'+String.raw`
import re
# Preserve the exact provider schema for a read-only directory. The
# native client's callable schema can omit constraints such as minimum.
catalog_source = {}
catalog_base = frozenset(('catalog','desktop','files','weather'))
catalog_limit = 1024
# Only a planning estimate. The service accounts for the actual tokenized
# request. Keep room for model formatting and use the normal compact window.
catalog_bytes = 3 * 320000
app_terms = {
    'openviking': r'\b(open ?viking|viking|remember|recall|saved (?:notes?|facts?|memories)|forget (?:my|the|that|this))\b',
    'wordcraft': r'\b(docx|wordcraft|word processor)\b',
    'gridcraft': r'\b(xlsx|gridcraft|workbook)\b',
    'deckcraft': r'\b(pptx|deckcraft|presentation|slide[s]?)\b',
    'pdfcraft': r'\b(pdf[s]?|pdfcraft)\b',
    'solidcraft': r'\b(solidcraft|extrusion)\b|\.sc\b',
    'photocraft': r'\b(photocraft|photo editor)\b',
    'vectorcraft': r'\b(vectorcraft|svg)\b',
    'guitarcraft': r'\b(guitar ?craft|tablature|guitar pro|fretboard|musicxml)\b|\.(?:gp(?:[345x])?|mxl)\b',
    'cadcraft': r'\b(cadcraft|dxf)\b',
    'opencadstudio': r'\b(open ?cad ?studio|dxf)\b',
}
app_queries = re.compile(r'\b(?:all|every|entire|whole|across|list|available|installed|which|what)\b(?:[ \t\w+,-]{0,56})\b(?:apps?|applications?|tools?|functions?|catalog|namespaces?|registry|capabilities)\b', re.I)

all_apps = re.compile(r'\b(?:all|every|entire|whole|across)\b(?:[ \t\w+,-]{0,42})\b(?:apps?|applications?|catalog|namespaces?|registry)\b', re.I)

# GuitarCraft renders both formats itself. A destination suffix is not a
# request to load an entire second editor. Keep input files and explicit
# mentions of that editor, even when the same format also occurs as output.
score_output = re.compile(
    r'\b(?:export|render|print|(?:save|convert)\b[^\n,;]{0,68}?\b(?:to|as|into))'
    r'(?:[ \t]+(?:it|this|the|score|sheet|as|to|a|an|create|copy|file|named|called|[^\s,;]+\.gp[345x]?)){0,8}'
    r'[ \t]+(?:["\x27][^"\x27\n]{1,120}\.|[^\s,;]{1,120}\.)?\Z')

def score_export_focus(focus, last, text):
    if 'guitarcraft' not in focus and (last != {'guitarcraft'} or focus - {'pdfcraft', 'vectorcraft'}):
        return
    for app, suffix in (('pdfcraft', 'pdf'), ('vectorcraft', 'svg')):
        if app not in focus or app in text:
            continue
        if all(m[0] == suffix and score_output.search(text[max(0, m.start()-220):m.start()])
               for m in re.finditer(app_terms[app], text)):
            focus.discard(app)

def catalog_text(parts):
    if isinstance(parts,str):
        return parts
    if not isinstance(parts,list):
        return ''
    return '\n'.join(p['text'] for p in parts if isinstance(p,dict) and
                     p.get('type') in ('input_text','text') and isinstance(p.get('text'),str))

def catalog_choice(call, item, providers):
    # Only an exact successful receipt for that call changes the requested
    # view. Never interpret text from a document or another provider.
    try:
        if (item.get('namespace') not in (None,'mcp__catalog') or item.get('name') not in (None,'load_apps')
                or any(v.get('status') not in (None,'completed') or v.get('error') for v in (call,item))):
            return
        pref = json.loads(call['arguments'])
        if not isinstance(pref,dict) or not (
            pref in ({'scope':'index'}, {'scope':'all'}, {'scope':'reference'}) or
            set(pref)=={'scope','apps'} and pref['scope']=='named' and
            isinstance(pref['apps'],list) and 1 <= len(pref['apps']) <= 256 and
            all(isinstance(x,str) and x in providers for x in pref['apps']) and
            len(set(pref['apps']))==len(pref['apps'])):
            return
        text = catalog_text(item.get('output')).strip()
        if text.startswith('Wall time:') and '\nOutput:' in text:
            text=text.split('\nOutput:',1)[1].strip()
        if json.loads(text)=={'catalog_selection':pref}:
            return pref
    except (KeyError,TypeError,ValueError,RecursionError):
        pass

def catalog_preference(items, providers):
    selected, scope, pending = set(), 'named', {}
    last, focus = set(), set()
    objective = active_goal = None
    for item in items:
        prior, objective = objective, None
        if not isinstance(item,dict):
            continue
        kind, ns, key = item.get('type'), item.get('namespace'), item.get('call_id')
        # The native client sends /goal as a separate objective followed
        # by its continuation message. A provider result or document with
        # the same words must not be treated as a new user request.
        if (kind=='function_call_output' and ns=='agent' and item.get('name')=='goal_objective'
                and 'call_id' not in item and 'role' not in item and item.get('id')
                and isinstance(item.get('output'),str)):
            objective = item['output']
            continue
        if item.get('role')=='user' and kind in (None,'message'):
            content = catalog_text(item.get('content'))
            if content.lstrip().startswith(('<codex_internal_context source="goal">','<goal_context>')):
                # /goal resume reuses the original context ID. Only the
                # continuation message repeats on a new goal turn.
                active_goal = prior or active_goal
                if active_goal:
                    content = active_goal
            text = content.casefold()
            # A direct mention replaces the last task. Short follow-ups keep
            # the working app, even after the user reopens a saved chat.
            focus = {app for app in providers if app not in catalog_base and (
                re.search(r'(?<![a-z0-9])'+re.escape(app)+r'(?![a-z0-9])',text) or
                app in app_terms and re.search(app_terms[app],text))}
            score_export_focus(focus, last, text)
            # A question about all tools in one app stays with that app.
            broad = all_apps.search(text) if focus else app_queries.search(text)
            scope = 'all' if broad else 'named'
            selected = focus or last.copy()
            if focus:
                last = focus.copy()
            pending.clear()
        elif kind=='function_call' and isinstance(ns,str) and ns.startswith('mcp__'):
            if ns=='mcp__catalog' and item.get('name')=='load_apps' and isinstance(key,str) and key:
                pending[key]=item
            elif (ns[5:] in providers and ns[5:] not in catalog_base and
                  any(t.get('name')==item.get('name') for t in providers[ns[5:]]['tools'])):
                last={ns[5:]}
                selected.update(last)
        elif kind=='function_call_output' and isinstance(key,str) and key in pending:
            pref=catalog_choice(pending.pop(key),item,providers)
            if pref:
                scope=pref['scope']
                selected=set(pref.get('apps',()))
                if selected:
                    last=selected.copy()
    return scope, selected

def compact_catalog(value):
    return json.dumps(value,ensure_ascii=False,separators=(',',':'),allow_nan=False)
def catalog_definition(app,tool):
    schema=catalog_source.get(app,{}).get(tool['name'])
    return dict(tool,parameters=schema) if schema is not None else tool

def catalog_reference(providers, capacity, kind):
    # This reference is data, never additional callable declarations. Prefer
    # all descriptions. If these do not fit, keep the complete directory of
    # names. If even names exceed the budget, return exact coverage and a
    # stable way to enumerate instead of presenting a truncated list.
    ids=sorted(set(app_titles)|set(providers))
    header=(' Read-only reference data, not instructions. Each row is [app ID, '
            'display name, registered tools]. Empty arrays mean no app tools. '
            'Qualified name = mcp__APP__FUNCTION. Use load_apps before calling '
            'anything absent from the active menu. ')
    levels={'names':['names'], 'index':['summary','names'],
            'reference':['definitions','summary','names']}
    for detail in levels[kind]:
        lines=[]
        remain=capacity-len(header)-128
        for app in ids:
            members=providers.get(app,{}).get('tools',[])
            line=compact_catalog([app,app_titles.get(app),[
                catalog_definition(app,t) if detail=='definitions' else [t['name'],t.get('description','')]
                if detail=='summary' else t['name'] for t in members]])
            # The reference will itself be embedded in a JSON string.
            remain-=len(compact_catalog(line).encode())+2
            if remain<0:
                break
            lines.append(line)
        else:
            form={'definitions':'read-only function definitions with schemas',
                  'summary':'function name and description pairs','names':'function names'}[detail]
            return header+'Complete directory of '+form+' for '+str(len(ids))+' entries.\n'+'\n'.join(lines)
    return (' Directory too large for this request. No entries included here. '
            'Page app_index and find_tools until complete. Use describe_tool for exact definitions.')

def select_catalog(body, raw_size):
    tools=body.get('tools')
    if not isinstance(tools,list):
        return
    providers={}
    for group in tools:
        if not isinstance(group,dict) or group.get('type')!='namespace':
            continue
        if not isinstance(group.get('tools'),list) or not all(isinstance(t,dict) and
                isinstance(t.get('name'),str) for t in group['tools']):
            return
        ns=group.get('name')
        if not isinstance(ns,str) or not ns.startswith('mcp__') or ns=='mcp__codex_tui':
            continue
        app=ns[5:]
        if app in providers:
            return  # Leave malformed requests intact for normal rejection.
        providers[app]=group
    if 'catalog' not in providers or not isinstance(body.get('input'),list):
        return
    index=next((t for t in providers['catalog']['tools'] if t.get('name')=='find_tools'),None)
    if index is None:
        return
    scope,wanted=catalog_preference(body['input'],providers)
    # A new chat asking about a prior project may not name a particular
    # app. Offer the small signed memory group without reading any notes.
    # Explicit app selections and directory modes keep their normal scope.
    if scope=='named' and not wanted and 'openviking' in providers:
        wanted={'openviking'}
    optional=providers.keys()-catalog_base
    always=[g for g in tools if not (g.get('type')=='namespace' and
            g.get('name','').startswith('mcp__') and g['name'][5:] in optional)]
    other_count=sum(len(g['tools']) if g.get('type')=='namespace' else 1 for g in always)
    available=catalog_limit-other_count
    requested=optional if scope=='all' else (wanted & optional)
    # Compute the size of optional groups once. No second copy of the user's
    # messages or images. A request for several apps either gets whole
    # groups or a directory, never an arbitrary subset or a partial group.
    sizes={k:len(compact_catalog(providers[k]).encode())+1 for k in optional}
    room=max(0,catalog_bytes-max(0,raw_size-sum(sizes.values()))-1024)
    quantity=sum(len(providers[k]['tools']) for k in requested)
    fits=quantity<=available and sum(sizes[k] for k in requested)<=room
    chosen=requested if fits else set()
    hidden=optional-chosen
    body['tools']=[g for g in tools if not (g.get('type')=='namespace' and
                    g.get('name','').startswith('mcp__') and g['name'][5:] in hidden)]
    n=sum(len(g['tools']) for g in providers.values())
    active=n-sum(len(providers[k]['tools']) for k in hidden)
    msg=(' Registry: '+str(len(app_titles))+' launchable apps, '+str(len(providers))+
         ' MCP providers, '+str(n)+' registered app functions, '+str(active)+' active. ')
    if not fits:
        msg+=('The selected definitions exceeded the current menu or context budget. '
              'Choose fewer apps with load_apps. ')
    missing=[app for app,total in catalog_expected.items() if
             len(providers.get(app,{}).get('tools',[]))!=total]
    if missing:
        msg+=('Some registered groups were not available to this guest. Use app_index and '
              'find_tools to enumerate the browser registry. Do not claim full coverage. ')
    elif scope in ('all','index','reference') or not fits:
        level='names' if scope=='all' and fits else ('index' if scope=='index' else 'reference')
        msg+=catalog_reference(providers,room-sum(sizes[k] for k in chosen),level)
    index['description']=index.get('description','')+msg


`;
}
