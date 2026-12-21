import json, time, sys, http.server, threading, functools, os
from playwright.sync_api import sync_playwright
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
srv=http.server.ThreadingHTTPServer(('127.0.0.1',8765),functools.partial(http.server.SimpleHTTPRequestHandler,directory=ROOT))
threading.Thread(target=srv.serve_forever,daemon=True).start()
els=[]
names=[('cafe','測試咖啡A','24/7'),('convenience','測試超商B','24/7'),('cafe','測試咖啡C','Mo-Su 00:00-00:01'),('cafe','測試咖啡D',''),('convenience','測試超商E','Mo-Su 06:00-23:59')]
for i,(k,n,h) in enumerate(names):
    t={'name':n}; t['amenity' if k=='cafe' else 'shop']=k
    if h: t['opening_hours']=h
    els.append({'type':'node','id':i+1,'lat':25.0478+0.0008*(i+1),'lon':121.517+0.0005*i,'tags':t})
fake=json.dumps({'elements':els})
out=[]
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    ctx=b.new_context(viewport={'width':390,'height':844},geolocation={'latitude':25.0478,'longitude':121.517},permissions=['geolocation'],timezone_id='Asia/Taipei')
    pg=ctx.new_page()
    errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.route('**/api/interpreter',lambda r:r.fulfill(status=200,content_type='application/json',body=fake))
    pg.route('**/tile.openstreetmap.org/**',lambda r:r.fulfill(status=204,body=''))
    pg.route('https://fonts.googleapis.com/**',lambda r:r.fulfill(status=200,content_type='text/css',body=''))
    pg.goto('http://127.0.0.1:8765/index.html')
    pg.wait_for_function("document.querySelectorAll('#rows li').length>0",timeout=15000)
    out.append('status: '+pg.inner_text('#status'))
    out.append('rows: '+' | '.join(x.split('\n')[0] for x in pg.locator('#rows li').all_inner_texts()))
    out.append('sorts: '+pg.inner_text('#sort').replace('\n',' '))
    pg.screenshot(path='/tmp/1_list.png')
    pg.click('text=載入範例回報')
    out.append('after demo: '+' | '.join(x.replace('\n',' ') for x in pg.locator('#rows li').all_inner_texts()))
    pg.locator('#rows li button').first.click()
    out.append('info: '+pg.inner_text('#view-info')[:300].replace('\n',' / '))
    pg.screenshot(path='/tmp/2_info.png')
    # 前往 → simulate leaving and returning
    with ctx.expect_page() as newp: pg.click('#view-info a.btn')
    newp.value.close()
    time.sleep(3.5)
    pg.evaluate("window.dispatchEvent(new Event('focus'))")
    pg.wait_for_selector('#view-report:not([hidden]) .arrive',timeout=5000)
    out.append('arrival: '+pg.inner_text('#view-report')[:200].replace('\n',' / '))
    pg.screenshot(path='/tmp/3_arrive.png')
    pg.click('text=進不去？一鍵回報客滿，推薦下一家')
    out.append('next: '+pg.inner_text('#view-info')[:200].replace('\n',' / '))
    pg.screenshot(path='/tmp/4_next.png')
    # normal report via manual link
    pg.click('text=已經在這裡？回報現況')
    pg.click('label[for=cold-3]'); pg.click('label[for=seat-3]'); pg.click('#view-report button[type=submit]')
    out.append('after report: '+pg.inner_text('#view-info')[:160].replace('\n',' / '))
    out.append('errors: '+str(errs))
    b.close()
srv.shutdown()
print('\n'.join(out))
