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
let linked=null;
window.test={windows,owner,actions:[]};
const host={ui:{make},connectDesktop({notify}){
  const api={
    directory(human){
      if(!human)throw Error('expected local view');
      return windows.map(row=>({...row,linked:linked===row,
        ...(!linked&&row.access!=='none'?{use(){linked=row;test.actions.push(row.window);notify();}}:{})}));
    },
    state:()=>({linked,busy:false,notice:''}),
    view:()=>test.actions.push('view'),
    stop:()=>{linked=null;notify();},
    catalog:()=>[{name:'WordCraft',id:'wordcraft',editor:true}]
  };
  return api;
}};
const a=appsPanel(host,owner.signal,{focus(){},hideCosts(){}});
body.append(a.toggle,a.strip,a.panel);
"""
with sync_playwright() as pw:
    browser = pw.chromium.launch()
    for width, height in [(1366, 800), (390, 795), (320, 568)]:
        page = browser.new_page(viewport={'width': width, 'height': height})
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
        page.keyboard.press('Escape')
        expect(menu).to_be_hidden()
        page.evaluate('test.owner.abort()')
        page.close()
        print('PASS picker, labels, duplicate titles, exact click, live removal, focus, View and disconnect',width)
    browser.close()
