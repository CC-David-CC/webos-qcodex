"""Exercise the qcodex window picker in Chromium without an account or model."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

root = Path(__file__).resolve().parents[1]
fixture = r"""
import {appsPanel} from '/apps-panel.mjs';
const owner=new AbortController();
const make=(tag,cls='',text='')=>Object.assign(document.createElement(tag),{className:cls,textContent:text});
const body=document.querySelector('main');
const windows=[
  {window:'14',name:'WordCraft',path:'My plan.docx',workspace:1,access:'read-write'},
  {window:'15',name:'WordCraft',path:'My plan.docx',workspace:1,access:'read-write'},
  {window:'16',name:'Reader',path:'<b>Notes</b>',workspace:1,access:'read'},
  {window:'17',name:'Files',path:'Files',workspace:2,access:'none',reason:'Other workspace'},
];
let linked=null,choices;
window.test={windows,owner,actions:[]};
const draft=make('textarea','');
draft.value='Unsubmitted';
const host={ui:{make},connectDesktop({notify}){
  test.offer=()=>{
    choices={labels:['Portland, OR, US','Portland, ME, US'],choose(index,event){
      if(!event.isTrusted)throw Error('Untrusted');
      const place=choices.labels[index];
      test.actions.push(place);
      choices={labels:[],receipt:{place,stale:true,current:{temperatureC:10,temperatureF:50,summary:'clear'}}};
      notify();
    }};
    notify();
  };
  const api={
    directory(human){
      if(!human)throw Error('expected local view');
      return windows.map(row=>({...row,linked:linked===row,
        ...(!linked&&row.access!=='none'?{use(){linked=row;test.actions.push(row.window);notify();}}:{})}));
    },
    state:()=>({linked,busy:false,notice:'',choices}),
    dismissPlaces:()=>{choices=null;notify();},
    view:()=>test.actions.push('view'),
    stop:()=>{linked=null;notify();},
    catalog:()=>[{name:'WordCraft',id:'wordcraft',editor:true}]
  };
  return api;
}};
const a=appsPanel(host,owner.signal,{focus(){draft.focus()},hideCosts(){}});
body.append(a.toggle,a.strip,a.panel,draft);
"""
with sync_playwright() as pw:
    browser = pw.chromium.launch()
    for width,height,touch in [(1366,800,False),(390,795,False),(320,568,False),(390,795,True)]:
        page = browser.new_page(has_touch=touch,viewport={'width': width, 'height': height})
        page.route('**/*', lambda r: r.fulfill(path=root/'apps-panel.mjs', content_type='application/javascript')
                   if r.request.url.endswith('/apps-panel.mjs') else r.fulfill(content_type='text/html',
                   body='<style>body{margin:0}main{height:100vh}</style><main class="window-content qcodex"></main>'))
        page.goto('https://windows.invalid/')
        page.add_style_tag(path=root/'style.css')
        page.add_script_tag(type='module',content=fixture)
        menu = page.locator('.qcodex-apps')
        rows = menu.locator('.qcodex-choice')
        def toggle():
            page.get_by_role('button',name='Apps',exact=True).click()
        toggle()
        expect(rows).to_have_count(4)
        expect(rows.locator('.qcodex-access')).to_have_text(['Read & edit','Read & edit','Read only','No access'])
        assert not rows.locator('b').count()
        assert menu.evaluate('e=>e.scrollWidth<=e.clientWidth')
        assert menu.locator('.qcodex-picker').evaluate('e=>e.scrollWidth<=e.clientWidth')
        find = page.get_by_role('searchbox',name='Find a window or document')
        find.fill('15')
        expect(rows).to_have_count(1)
        rows.locator('button').click()
        expect(menu).to_be_hidden()
        toggle()
        expect(rows).to_have_count(4)
        expect(rows.first).to_contain_text('Window 15')
        expect(rows.first).to_contain_text('Connected')
        find.fill('Files')
        expect(rows).to_have_count(1)
        page.evaluate('test.windows.pop()')
        expect(rows).to_have_count(0)
        expect(find).to_be_focused()
        find.fill('')
        rows.first.locator('button').click()
        assert page.evaluate('test.actions')==['15','view']
        page.get_by_role('button',name='Close editor link').click()
        toggle()
        expect(rows).to_have_count(3)
        if touch:find.focus()  # Touch launch avoids opening a soft keyboard.
        page.keyboard.press('Escape')
        expect(menu).to_be_hidden()
        page.evaluate('test.offer()')
        choice=page.get_by_role('button',name='Portland, ME, US',exact=True)
        choice.evaluate('node=>node.click()')
        assert page.evaluate('test.actions')==['15','view']
        if touch:
            choice.tap()
        else:
            choice.focus()
            page.keyboard.press('Enter')
            expect(page.locator('textarea')).to_be_focused()
        assert page.evaluate('test.actions')==['15','view','Portland, ME, US']
        expect(page.locator('textarea')).to_have_value('Unsubmitted')
        strip=page.locator('.qcodex-live')
        expect(strip).to_contain_text('Portland, ME, US · clear · 10 °C / 50 °F · Cached')
        assert strip.evaluate('el=>el.scrollWidth<=el.clientWidth')
        page.get_by_role('button',name='Dismiss',exact=True).click()
        expect(strip).to_be_hidden()
        page.evaluate('test.owner.abort()')
        page.close()
        print('PASS picker, labels, duplicate titles, exact click, live removal, focus, disconnect and trusted Weather choices',width,'touch' if touch else 'keyboard')
    browser.close()
