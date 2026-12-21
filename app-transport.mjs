// Shared policy for the standalone stdio and WebOS loopback adapters.
export const commandTimeout = String.raw`def command_timeout(packet,app):
    # Startup belongs to the original editor window. Desktop observes mount,
    # failure and close. MCP cancellation and stdin EOF still kill this child.
    params = packet.get("params", {})
    name = params.get("name")
    args = params.get("arguments")
    if isinstance(args, dict):
        if app == "wordcraft" and name in ("new_document", "open_document"):
            return None
        if app == "desktop" and name == "launch_app" and args.get("app") == "wordcraft":
            return None
        file = args.get("file")
        if app == "files" and name == "open_document" and isinstance(file, str) and file.lower().endswith(".docx"):
            return None
    return 125

`;

// Each private ARM64 guest runs a single loopback listener, independent of
// provider count. MCP namespaces remain distinct in the native client.
// The existing signed Responses stream and browser command decide whether
// an operation is authorized. The public local token is only a placeholder.
export const appTransport = String.raw`# Streamable HTTP over the private loopback of this one browser VM.
# The host command still checks tools/list, callId, arguments and completion.
import secrets, select, socketserver, subprocess, threading, time
from http.server import BaseHTTPRequestHandler

def encode_mcp(data):
    return json.dumps(data,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()

${commandTimeout}

class AppChannel:
    def __init__(self, app):
        self.app=app
        self.lock=threading.Lock()
        self.listing=self.link=self.pending=None
        self.closed=False

    def cancel(self,ident):
        with self.lock:
            if ident is None:
                self.closed=True
            if self.pending and (ident is None or self.pending[0]==ident):
                self.pending[1].kill()
                self.pending=None

    def request(self,ident,method,params,connection):
        # RPC identifiers belong to a single namespace on this listener. No
        # caller can supply the command path, listing, link or operation ID.
        if method=='initialize':
            if not isinstance(params.get('protocolVersion'),str):
                raise ValueError
            return dict(result=dict(protocolVersion=params['protocolVersion'],capabilities=dict(tools={}),
                                    serverInfo=dict(name=self.app,version='1.0.0')))
        if method=='ping':
            return dict(result={})
        if method not in ('tools/list','tools/call'):
            return dict(error=dict(code=-32601,message='Unknown method'))
        with self.lock:
            if self.closed:
                raise ValueError
            if self.pending:
                return dict(error=dict(code=-32001,message='Wait for the pending operation.'))
            packet=dict(method=method)
            request=None
            if method=='tools/call':
                name=params['name']
                meta=params.get('_meta')
                if (self.listing is None or not isinstance(name,str) or
                        name not in catalog_source.get(self.app,{}) or
                        not isinstance(meta,dict) or not isinstance(meta.get('callId'),str)):
                    raise ValueError
                request=dict(operation='op_'+secrets.token_hex(16),tool='mcp__'+self.app+'__'+name)
                packet.update(params=dict(name=name,arguments=params.get('arguments',{})),
                    providerCall=meta['callId'],request=request,listing=self.listing,link=self.link)
            else:
                self.listing=None
                catalog_source.pop(self.app,None)
            data=encode_mcp(packet)+b'\n'
            if len(data)>32768:
                raise ValueError
            p=subprocess.Popen(['/run/kw/bin/'+self.app+'_mcp'],stdin=subprocess.PIPE,
                               stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
            current=(ident,p)
            self.pending=current
        try:
            timeout=command_timeout(packet,self.app)
            deadline=None if timeout is None else time.monotonic()+timeout
            while True:
                try:
                    out,_=p.communicate(data,timeout=0.5)
                    break
                except subprocess.TimeoutExpired:
                    data=None
                    # Responses are one-shot. Drop the command if its caller
                    # closes the socket instead of sending a cancellation.
                    if ((deadline is not None and time.monotonic()>=deadline) or
                            select.select([connection],[],[],0)[0]):
                        raise
            with self.lock:
                if self.pending is not current or p.returncode or len(out)>5*1024*1024:
                    raise ValueError
                reply=guest['parse'](out)
                if not isinstance(reply,dict) or reply.get('request')!=request or 'result' not in reply:
                    raise ValueError
                if request is None:
                    tools=reply['result']['tools']
                    source={t['name']:t['inputSchema'] for t in tools}
                    if (len(source)!=len(tools) or not isinstance(reply.get('listing'),str)
                            or not 1<=len(tools)<=256):
                        raise ValueError
                    catalog_source[self.app]=source
                    self.listing=reply['listing']
                if 'link' in reply:
                    self.link=reply['link']
                return dict(result=reply['result'])
        finally:
            if p.poll() is None:
                p.kill()
                p.wait()
            with self.lock:
                if self.pending is current:
                    self.pending=None

class AppHandler(BaseHTTPRequestHandler):
    def log_message(self,*args):
        pass

    def finish_mcp(self,status,body=None):
        self.close_connection=True
        raw=encode_mcp(body) if body is not None else b''
        self.send_response_only(status)
        self.send_header('Connection','close')
        self.send_header('Content-Length',str(len(raw)))
        if body is not None:
            self.send_header('Content-Type','application/json')
        self.end_headers()
        if raw:
            self.wfile.write(raw)

    def do_GET(self):
        self.finish_mcp(405)
    do_DELETE=do_GET

    def do_POST(self):
        h=self.headers
        app=self.server.channels.get(self.path)
        if (app is None or self.path!=self.requestline.split()[1]
                or h.get_all('Host')!=['127.0.0.1:'+str(self.server.server_port)]
                or h.get_all('Authorization')!=['Bearer '+guest['PLACEHOLDER']]
                or any(k in h for k in ('Transfer-Encoding','Content-Encoding','Origin','Cookie','Expect'))
                or len(h.get_all('Content-Length',[]))!=1
                or len(h.get_all('Content-Type',[]))!=1 or h.get_content_type()!='application/json'):
            return self.finish_mcp(403)
        ident=None
        try:
            if not re.fullmatch('[0-9]{1,5}',h['Content-Length']):
                raise ValueError
            length=int(h['Content-Length'])
            if not 0<length<=65536:
                raise ValueError
            data=self.rfile.read(length)
            if len(data)!=length:
                raise ValueError
            msg=guest['parse'](data)
            if not isinstance(msg,dict) or not isinstance(msg.get('method'),str):
                raise ValueError
            method=msg['method']
            if 'id' in msg:
                if type(msg['id']) not in (str,int):
                    raise ValueError
                ident=msg['id']
            params=msg.get('params',{})
            if msg['jsonrpc']!='2.0' or not isinstance(params,dict):
                raise ValueError
            if ident is None:
                if method=='notifications/cancelled':
                    if type(params.get('requestId')) not in (str,int):
                        raise ValueError
                    app.cancel(params['requestId'])
                elif not method.startswith('notifications/'):
                    raise ValueError
                return self.finish_mcp(202)
            answer=app.request(ident,method,params,self.connection)
        except (ValueError,KeyError,TypeError,RecursionError,OSError,subprocess.SubprocessError):
            answer=dict(error=dict(code=-32603,message='Unconfirmed. Inspect the app before continuing.'))
        self.finish_mcp(200,dict(jsonrpc='2.0',id=ident,**answer))

class AppRelay(socketserver.ThreadingMixIn,guest['LocalServer']):
    daemon_threads=True
    request_queue_size=160

    def __init__(self):
        super().__init__(('127.0.0.1',0),AppHandler)
        self.channels={}
        self.stopping=threading.Event()
        self.slots=threading.BoundedSemaphore(24)

    def process_request(self,request,address):
        # The native client initializes many namespaces concurrently. Apply
        # backpressure before spawning a thread or a guest command.
        while not self.stopping.is_set():
            if self.slots.acquire(timeout=0.1):
                try:
                    return super().process_request(request,address)
                except BaseException:
                    self.slots.release()
                    raise
        self.shutdown_request(request)

    def process_request_thread(self,request,address):
        try:
            super().process_request_thread(request,address)
        finally:
            self.slots.release()

    def handle_error(self,*args):
        # A closed guest connection needs no browser or terminal log.
        pass

app_relay=None

def attach_apps(argv,settings):
    global app_relay
    servers=settings.get('mcp_servers',{})
    names=[app for app in sorted(set(catalog_expected)|{'catalog'})
           if re.fullmatch('[a-z][a-z0-9_-]*',app) and
           servers.get(app,{}).get('url')=='http://127.0.0.1:1/webos']
    if not names:
        return
    if app_relay is not None:
        raise ValueError
    listener=AppRelay()
    try:
        prefix='/app/'+secrets.token_hex(16)+'/'
        extra=[]
        for app in names:
            path=prefix+app
            listener.channels[path]=AppChannel(app)
            url='http://127.0.0.1:'+str(listener.server_port)+path
            extra.extend(['-c','mcp_servers.'+app+'.url='+json.dumps(url)])
        argv[1:1]=extra
        threading.Thread(target=listener.serve_forever,args=(0.1,),daemon=True).start()
        app_relay=listener
    except BaseException:
        listener.server_close()
        raise

def detach_apps():
    global app_relay
    if app_relay is not None:
        app_relay.stopping.set()
        for app in app_relay.channels.values():
            app.cancel(None)
        app_relay.shutdown()
        app_relay.server_close()
        app_relay=None
        catalog_source.clear()
`;
