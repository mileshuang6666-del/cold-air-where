import json, time, sys, http.server, threading, functools, os
from playwright.sync_api import sync_playwright
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
srv=http.server.ThreadingHTTPServer(('127.0.0.1',8765),functools.partial(http.server.SimpleHTTPRequestHandler,directory=ROOT))
threading.Thread(target=srv.serve_forever,daemon=True).start()
els=[]
names=[('cafe','測試咖啡A','24/7'),('convenience','測試超商B','24/7'),('cafe','測試咖啡C','Mo-Su 00:00-00:01'),('cafe','測試咖啡D',''),('convenience','測試超商E','Mo-Su 06:00-23:59'),('convenience','測試超商E','')]
extra={4:{'branch':'站前'},5:{'addr:street':'忠孝西路一段','addr:housenumber':'50'}}
for i,(k,n,h) in enumerate(names):
    t={'name':n}; t['amenity' if k=='cafe' else 'shop']=k
    t.update(extra.get(i,{}))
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
    pg.route('**/data/**',lambda r:r.fulfill(status=404,body=''))  # 不讀固定資料，改用上面的測試地點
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
    # 回報頁文案與實際一致：不再寫「點兩下」，抵達提示不重複店名
    rep_txt=pg.inner_text('#view-report'); arr_txt=pg.inner_text('#view-report .arrive'); full_name=pg.inner_text('#view-report .place-name')
    assert '點兩下' not in rep_txt and full_name not in arr_txt and rep_txt.count(full_name)==1,(rep_txt)
    pg.click('text=進不去？一鍵回報客滿，推薦下一家')
    # 進不去之後：那家店（先前範例回報是有位子）要變成客滿，排到綜合最後，推薦的下一家不是它
    assert pg.inner_text('#view-info .place-name')!=full_name
    pg.click('#view-info .close')
    rows=[x.replace('\n',' ') for x in pg.locator('#rows li').all_inner_texts()]
    hit=[r for r in rows if r.startswith(full_name)]
    assert hit and '客滿' in hit[0] and all('客滿' in r for r in rows[rows.index(hit[0]):]),('full not applied',rows)
    assert pg.locator('.mk--full, .dot--full').count()>=1,'map marker not full'
    out.append('after cannot-enter: '+hit[0]+' (第 '+str(rows.index(hit[0])+1)+'/'+str(len(rows))+'，後面只剩客滿的)')
    # 清單不可橫向破版；同名分店要帶分店或路名
    ov=pg.evaluate("(function(){var v=document.querySelector('#view-list');return [v.scrollWidth,v.clientWidth]})()")
    assert ov[0]<=ov[1],('list overflows',ov)
    subs=pg.locator('#rows li .sub').all_inner_texts()
    assert any(x.startswith('站前店') for x in subs) and any(x.startswith('忠孝西路一段 50 號') for x in subs),subs
    out.append('overflow: '+str(ov)+' / branches ok')
    pg.locator('#rows li button').first.click()
    out.append('next: '+pg.inner_text('#view-info')[:200].replace('\n',' / '))
    pg.screenshot(path='/tmp/4_next.png')
    # normal report via manual link
    pg.click('text=已經在這裡？回報現況')
    pg.click('label[for=cold-3]'); pg.click('label[for=seat-3]'); pg.click('#view-report button[type=submit]')
    out.append('after report: '+pg.inner_text('#view-info')[:160].replace('\n',' / '))
    # 換一家：跳到下一家，不回清單、不重複
    first=pg.inner_text('#view-info .info-head')
    pg.click('#view-info .actions.two button.ghost')
    second=pg.inner_text('#view-info .info-head')
    assert pg.is_visible('#view-info') and second!=first,('another',first,second)
    out.append('another: '+first.replace('\n',' ')+' -> '+second.replace('\n',' ')+' / '+pg.inner_text('#view-info .done'))
    out.append('errors: '+str(errs))
    # 定位被拒絕：出現手動輸入；輸入地點後以它為起點；重新開啟不再要求定位
    ctx2=b.new_context(viewport={'width':390,'height':844},timezone_id='Asia/Taipei')
    ctx2.add_init_script("window.__geoCalls=0;navigator.geolocation.getCurrentPosition=function(ok,err){window.__geoCalls++;setTimeout(function(){err({code:1})},10)}")
    p2=ctx2.new_page(); errs2=[]; p2.on('pageerror',lambda e:errs2.append(str(e)))
    p2.route('**/api/interpreter',lambda r:r.fulfill(status=200,content_type='application/json',body=fake))
    p2.route('**/data/**',lambda r:r.fulfill(status=404,body=''))
    p2.route('**/tile.openstreetmap.org/**',lambda r:r.fulfill(status=204,body=''))
    p2.route('**/nominatim.openstreetmap.org/**',lambda r:r.fulfill(status=200,content_type='application/json',body='[]'))
    p2.goto('http://127.0.0.1:8765/index.html')
    p2.wait_for_selector('#manual:not([hidden])',timeout=15000)
    p2.wait_for_function("document.querySelectorAll('#rows li button').length>0",timeout=15000)
    out.append('denied notice: '+p2.inner_text('#notice'))
    p2.fill('#manual-q','不存在的地方xyz'); p2.press('#manual-q','Enter')
    p2.wait_for_function("document.querySelector('#notice').textContent.indexOf('找不到')===0",timeout=10000)
    p2.fill('#manual-q','西門站'); p2.press('#manual-q','Enter')
    p2.wait_for_function("document.querySelector('#notice').textContent.indexOf('以「西門」為起點')===0",timeout=10000)
    out.append('manual: '+p2.inner_text('#notice'))
    assert p2.evaluate("window.__geoCalls")==1
    p2.reload(); p2.wait_for_selector('#manual:not([hidden])',timeout=15000)
    assert p2.evaluate("window.__geoCalls")==0,'asked again after denial'
    out.append('reopen after denial: geo calls = 0, notice = '+p2.inner_text('#notice'))
    p2.click('#btn-locate'); time.sleep(.3)
    assert p2.evaluate("window.__geoCalls")==1
    out.append('errors2: '+str(errs2))
    # 飲料店不出現在清單
    # 綜合排序：近而且剛有人回報「剛好、位子不多」（營業時間未知）要排在較遠、沒回報的前面
    order=p2.evaluate("(function(){var now=Date.now();var a={id:'a',dist:75,open:null},b={id:'b',dist:225,open:true},c={id:'c',dist:225,open:null};var m=new Map([['a',CAL.summarize([{t:now-60000,cold:2,seat:2}],now)]]);return CAL.sortPlaces([b,c,a],'best',m).map(function(p){return p.id})})()")
    assert order==['a','b','c'],order
    out.append('best order: '+str(order))
    # 最新一則是客滿就以客滿為準；之後有人回報有位子才解除
    sm=p2.evaluate("(function(){var now=Date.now();return [CAL.summarize([{t:now-600000,cold:3,seat:3},{t:now-1000,seat:1}],now).seat,CAL.summarize([{t:now-600000,seat:1},{t:now-1000,cold:2,seat:3}],now).seat]})()")
    assert sm[0]==1 and sm[1]!=1,sm
    names=p2.evaluate("CAL.parsePlaces({elements:[{type:'node',id:1,lat:25,lon:121,tags:{amenity:'cafe',name:'50嵐'}},{type:'node',id:2,lat:25,lon:121,tags:{amenity:'cafe',name:'星巴克'}},{type:'node',id:3,lat:25,lon:121,tags:{amenity:'cafe',name:'COCOA 咖啡'}},{type:'node',id:4,lat:25,lon:121,tags:{amenity:'cafe',name:'CoCo都可'}}]},{lat:25,lon:121}).map(function(p){return p.name})")
    assert names==['星巴克','COCOA 咖啡'],names
    out.append('takeaway filter: '+str(names))
    b.close()
srv.shutdown()
print('\n'.join(out))
