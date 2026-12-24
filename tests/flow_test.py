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
# 對比值：文字色（可帶透明度的墊底）對背景；主卡用 153 度漸層在元素四角的實際顏色
CONTRAST_JS=r'''(function(){
function rgb(c){var m=c.match(/[\d.]+/g).map(Number);return {r:m[0],g:m[1],b:m[2],a:m.length>3?m[3]:1}}
function lum(c){function f(v){v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)}return 0.2126*f(c.r)+0.7152*f(c.g)+0.0722*f(c.b)}
function over(top,bot){return {r:top.r*top.a+bot.r*(1-top.a),g:top.g*top.a+bot.g*(1-top.a),b:top.b*top.a+bot.b*(1-top.a),a:1}}
function cr(a,b){var x=lum(a),y=lum(b);if(x<y){var t=x;x=y;y=t}return (x+0.05)/(y+0.05)}
var STOPS=[[0.0833,{r:0x6a,g:0xa0,b:0xff,a:1}],[0.5417,{r:0x48,g:0x80,b:0xf7,a:1}],[0.9167,{r:0x35,g:0x64,b:0xe4,a:1}]];
function grad(t){if(t<=STOPS[0][0])return STOPS[0][1];for(var i=1;i<STOPS.length;i++){if(t<=STOPS[i][0]){var a=STOPS[i-1],b=STOPS[i],k=(t-a[0])/(b[0]-a[0]);return {r:a[1].r+(b[1].r-a[1].r)*k,g:a[1].g+(b[1].g-a[1].g)*k,b:a[1].b+(b[1].b-a[1].b)*k,a:1}}}return STOPS[2][1]}
function heroBg(card,x,y){var r=card.getBoundingClientRect(),th=153*Math.PI/180,sx=Math.sin(th),cy=-Math.cos(th),len=Math.abs(r.width*sx)+Math.abs(r.height*cy);
  return grad(((x-(r.left+r.width/2))*sx+(y-(r.top+r.height/2))*cy)/len+0.5)}
var res={},white={r:255,g:255,b:255,a:1},root=getComputedStyle(document.documentElement);
function hex(v){v=v.trim().replace('#','');return {r:parseInt(v.slice(0,2),16),g:parseInt(v.slice(2,4),16),b:parseInt(v.slice(4,6),16),a:1}}
res.ink3=cr(hex(root.getPropertyValue('--ink-3')),white);
res.c2=cr(hex(root.getPropertyValue('--c2')),white);
var note=document.querySelector('#rows .note'); if(note) res.rowNote=cr(rgb(getComputedStyle(note).color),white);
var card=document.querySelector('#hero .hero');
['.hero-sub','.hero-age','.hero-chip'].forEach(function(sel){var e=card.querySelector(sel);if(!e)return;var b=e.getBoundingClientRect(),cs=getComputedStyle(e),fg=rgb(cs.color),pad=rgb(cs.backgroundColor),worst=99;
  [[b.left,b.top],[b.right,b.top],[b.left,b.bottom],[b.right,b.bottom]].forEach(function(pt){var bg=heroBg(card,pt[0],pt[1]);if(pad.a>0)bg=over(pad,bg);worst=Math.min(worst,cr(fg,bg))});res[sel]=worst});
Object.keys(res).forEach(function(k){res[k]=Math.round(res[k]*100)/100});return res})()'''
# 地圖標記：數量不超過上限、互不重疊、點下去命中自己、我的位置點不被蓋住；ids 是畫出來的（含收進 +N 的）
MAP_MAX=8
MARKER_JS=r"""(function(){
var bar=document.querySelector('#topbar').getBoundingClientRect(),sheet=document.querySelector('#sheet').getBoundingClientRect(),W=innerWidth;
var bad=[],n=0,ids=[],heads=[],circles=[],overlap=[],plus=0;
document.querySelectorAll('.leaflet-marker-icon.mk-wrap').forEach(function(w){var e=w.querySelector('.mk');if(!e)return;
  var r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2,mem=w.dataset.members?w.dataset.members.split(','):[];
  heads.push(w.dataset.id);ids.push(w.dataset.id);ids=ids.concat(mem);
  var b=e.querySelector('.mk-more');if((b?parseInt(b.textContent.slice(1),10):0)!==mem.length)bad.push('badge '+w.dataset.id);plus+=mem.length;
  circles.push({id:w.dataset.id,x:x,y:y,r:r.width/2});
  var top=document.querySelector('#topbar').offsetParent?bar.bottom:0;
  if(y<top+4||y>sheet.top-4||x<4||x>W-4)return; n++;
  var hit=document.elementFromPoint(x,y); if(!hit||!w.contains(hit)) bad.push(w.dataset.id+' -> '+(hit&&(hit.closest('.leaflet-marker-icon')||hit).className))});
for(var i=0;i<circles.length;i++)for(var j=i+1;j<circles.length;j++){var a=circles[i],c=circles[j];if(Math.hypot(a.x-c.x,a.y-c.y)<a.r+c.r)overlap.push(a.id+'x'+c.id)}
var me=document.querySelector('.me'),meBad=[];
if(me){var m=me.getBoundingClientRect(),mx=m.left+m.width/2,my=m.top+m.height/2;
  circles.forEach(function(c){var d=Math.hypot(c.x-mx,c.y-my);if(d<c.r+12)meBad.push(c.id+' '+Math.round(d)+'<'+(c.r+12))})}
var sel=document.querySelector('.mk--sel');
return {checked:n,bad:bad,me:!!me,meBad:meBad,heads:heads,ids:ids,overlap:overlap,plus:plus,dots:document.querySelectorAll('.leaflet-marker-icon .dot').length,
  sel:sel?sel.closest('.leaflet-marker-icon').dataset.id:null,zoom:null}})()"""
# 清單目前的順序：主卡那一家加清單各列
ORDER_JS="[document.querySelector('#hero .hero').dataset.id].concat([].map.call(document.querySelectorAll('#rows .row'),function(r){return r.dataset.id}))"
def check_map(pg,label,want=None):
    time.sleep(.9)
    mk=pg.evaluate(MARKER_JS)
    assert len(mk['ids'])<=MAP_MAX and len(set(mk['ids']))==len(mk['ids']),(label,'too many or dup',mk['ids'])
    assert not mk['bad'] and not mk['overlap'] and not mk['meBad'] and mk['dots']==0,(label,mk)
    if want is not None: assert set(mk['ids'])==set(want),(label,'map != list top',mk['ids'],want)
    return mk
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
    def noflow(sel):
        ov=pg.evaluate("(function(s){var v=document.querySelector(s);return [v.scrollWidth,v.clientWidth]})",sel)
        assert ov[0]<=ov[1],(sel+' overflows',ov); return ov
    out.append('summary: '+pg.inner_text('#summary'))
    assert '未營業，已隱藏' in pg.inner_text('#summary')
    out.append('origin pill: '+pg.inner_text('#btn-where').replace('\n',' '))
    out.append('hero: '+pg.inner_text('#hero').replace('\n',' / '))
    out.append('rows: '+' | '.join(x.split('\n')[0] for x in pg.locator('#rows li').all_inner_texts()))
    out.append('sorts: '+pg.inner_text('#sort').replace('\n',' '))
    assert pg.is_checked('#sort-best')
    # 沒有任何回報時：主卡不寫「現在最推薦」，「尚無回報」只出現一次
    assert pg.inner_text('#list-title')=='離你最近',pg.inner_text('#list-title')
    assert pg.inner_text('#hero').count('尚無回報')==1,pg.inner_text('#hero')
    assert '還沒有人回報' in pg.inner_text('#list-note')
    pg.screenshot(path='/tmp/1_list.png')
    pg.click('text=載入範例回報')
    out.append('after demo: hero '+pg.inner_text('#hero .hero-name')+' / '+' | '.join(x.replace('\n',' ') for x in pg.locator('#rows li').all_inner_texts()))
    assert pg.inner_text('#list-title') in ('現在最涼','現在最推薦')
    noflow('#view-list')
    # 觸控高度至少 44
    sizes=pg.evaluate("[document.querySelector('#hero .hero-go').getBoundingClientRect().height].concat([].map.call(document.querySelectorAll('#sort label'),function(l){return l.getBoundingClientRect().height}))")
    assert all(h>=44 for h in sizes),sizes
    out.append('touch heights: '+str(sizes))
    # 小字對比至少 4.5:1
    con=pg.evaluate(CONTRAST_JS); out.append('contrast: '+json.dumps(con))
    assert all(v>=4.5 for v in con.values()) and '.hero-sub' in con and '.hero-age' in con and 'rowNote' in con,con
    # 排序：主卡、標題跟著排序走；主卡那一家不在清單裡重複；「最冷」看得到冷度；副標一定看得到步行時間
    titles={}
    for k in ('cold','enter','near','best'):
        pg.click('label[for=sort-'+k+']')
        hid=pg.get_attribute('#hero .hero','data-id'); ids=pg.evaluate("[].map.call(document.querySelectorAll('#rows .row'),function(r){return r.dataset.id})")
        assert hid and hid not in ids and len(ids)==len(set(ids)),(k,hid,ids)
        titles[k]=pg.inner_text('#list-title')+'｜'+pg.inner_text('#list-note')+'｜'+pg.inner_text('#hero .hero-name')
        if k=='cold':
            wrong=pg.evaluate("[].filter.call(document.querySelectorAll('#rows .row.has-st'),function(r){return r.getAttribute('aria-label').indexOf('冷氣')>=0 && ['很冷','剛好','偏熱'].indexOf(r.querySelector('.st').textContent)<0}).map(function(r){return r.getAttribute('aria-label')})")
            assert not wrong,wrong
            assert pg.evaluate("[].some.call(document.querySelectorAll('#rows .row.has-st .note'),function(n){return n.textContent.indexOf('客滿')>=0})"),'cold sort should still show 客滿 in note'
    assert len(set(v.split('｜')[0] for v in titles.values()))>=3,titles
    out.append('sort titles: '+json.dumps(titles,ensure_ascii=False))
    cut=pg.evaluate("[].filter.call(document.querySelectorAll('#rows .sub'),function(s){var b=s.querySelector('.sub-b');return !b||b.textContent.indexOf('步行')<0||b.scrollWidth>b.clientWidth+1||b.getBoundingClientRect().right>s.parentNode.getBoundingClientRect().right+1}).length")
    assert cut==0,cut
    # 主卡點進去是地點資訊（整頁）：結論 → 證據 → 前往／換一家
    pg.click('#hero .hero-open')
    pg.wait_for_selector('#view-info:not([hidden]) .i-dial')
    out.append('info: '+pg.inner_text('#view-info')[:300].replace('\n',' / '))
    assert pg.locator('#view-info .verdict').inner_text().strip()!=''
    noflow('#view-info')
    pg.screenshot(path='/tmp/2_info.png')
    # 空的回報格不放圖示；「回報現況」不用捲動就點得到（兩種螢幕高度）
    assert pg.locator('#view-info .slot.none svg').count()==0
    for vp in ((375,812),(390,844)):
        pg.set_viewport_size({'width':vp[0],'height':vp[1]}); pg.evaluate("document.querySelector('#view-info').scrollTop=0")
        ok=pg.evaluate("(function(){var b=document.querySelector('#btn-report'),r=b.getBoundingClientRect(),h=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);return [b.contains(h),Math.round(r.height),Math.round(r.bottom),Math.round(document.querySelector('.i-actions').getBoundingClientRect().top)]})()")
        assert ok[0] and ok[1]>=44 and ok[2]<=ok[3],('report link covered',vp,ok)
        off=pg.evaluate("[Math.round(document.querySelector('.official').getBoundingClientRect().bottom),Math.round(document.querySelector('.i-actions').getBoundingClientRect().top)]")
        assert off[0]<=off[1],('official card under action bar',vp,off)
    out.append('report link reachable: '+str(ok))
    # 前往 → 離開再回來 → 抵達回報
    assert 'google.com/maps/dir' in pg.get_attribute('#view-info a.btn','href')
    with ctx.expect_page() as newp: pg.click('#view-info a.btn')
    newp.value.close()
    time.sleep(3.5)
    pg.evaluate("window.dispatchEvent(new Event('focus'))")
    pg.wait_for_selector('#view-report:not([hidden]) .arrive',timeout=5000)
    out.append('arrival: '+pg.inner_text('#view-report')[:200].replace('\n',' / '))
    noflow('#view-report')
    pg.screenshot(path='/tmp/3_arrive.png')
    # 回報頁文案與實際一致：不寫「點兩下」，店名只出現一次
    rep_txt=pg.inner_text('#view-report'); full_name=pg.inner_text('#view-report .place-name-plain')
    assert '點兩下' not in rep_txt and rep_txt.count(full_name)==1 and '那裡冷嗎' in rep_txt,(rep_txt)
    # 沒選就送出要擋
    pg.click('#view-report button[type=submit]')
    assert '各選一個' in pg.inner_text('#view-report .form-error')
    # 錯誤訊息：選了一個會改成還差哪一個，兩個都選就消失
    pg.click('label[for=cold-2]'); assert '空位' in pg.inner_text('#view-report .form-error')
    pg.click('label[for=seat-2]'); assert pg.inner_text('#view-report .form-error').strip()==''
    # 進不去 → 一鍵回報客滿 → 在地圖上推薦下一家
    pg.click('#view-report .r-cant')
    pg.wait_for_selector('#view-next:not([hidden]) .hero')
    nxt=pg.inner_text('#view-next .hero-name')
    assert nxt!=full_name and full_name in pg.inner_text('#view-next .said') and '客滿' in pg.inner_text('#view-next .said'),(nxt,full_name)
    out.append('next: '+pg.inner_text('#view-next').replace('\n',' / ')[:200])
    pg.screenshot(path='/tmp/4_next.png')
    # 再換一家：不重複
    pg.click('text=再換一家')
    nxt2=pg.inner_text('#view-next .hero-name'); sub2=pg.inner_text('#view-next .hero-sub')
    assert pg.is_visible('#view-next') and (nxt2,sub2)!=(nxt,None) and nxt2 not in (full_name,)
    out.append('next again: '+nxt2+' / '+sub2)
    pg.click('text=回到清單')
    # 進不去之後：那家店（先前範例回報是有位子）要變成客滿，排到綜合最後
    rows=[x.replace('\n',' ') for x in pg.locator('#rows li').all_inner_texts()]
    hit=[r for r in rows if r.startswith(full_name)]
    assert hit and '客滿' in hit[0] and all('客滿' in r for r in rows[rows.index(hit[0]):]),('full not applied',rows)
    assert pg.inner_text('#hero .hero-name')!=full_name or len(rows)==0
    out.append('after cannot-enter: '+hit[0]+' (第 '+str(rows.index(hit[0])+1)+'/'+str(len(rows))+'，後面只剩客滿的)')
    # 清單不可橫向破版；同名分店要帶分店或路名
    ov=noflow('#view-list')
    subs=pg.locator('#rows li .sub').all_inner_texts()+[pg.inner_text('#hero .hero-sub')]
    assert any(x.startswith('站前店') for x in subs) and any(x.startswith('忠孝西路一段 50 號') for x in subs),subs
    out.append('overflow: '+str(ov)+' / branches ok')
    # 四種排序都能切
    for k in ('cold','enter','near','best'):
        pg.click('label[for=sort-'+k+']'); assert pg.is_checked('#sort-'+k) and pg.locator('#rows li').count()>0
    pg.locator('#rows li button').first.click()
    pg.wait_for_selector('#view-info:not([hidden]) .i-dial')
    # 手動回報
    pg.click('text=已經在這裡？回報現況')
    pg.click('label[for=cold-3]'); pg.click('label[for=seat-3]'); pg.click('#view-report button[type=submit]')
    out.append('after report: '+pg.inner_text('#view-info .done').replace('\n',' ')+' / '+pg.inner_text('#view-info .i-mid').replace('\n',' '))
    assert '已收到你的回報' in pg.inner_text('#view-info .done') and '很冷' in pg.inner_text('#view-info .i-mid')
    # 換一家：跳到下一家，不回清單、不重複
    first=pg.inner_text('#view-info .info-head')
    pg.click('#view-info .actions.two button.ghost')
    second=pg.inner_text('#view-info .info-head')
    assert pg.is_visible('#view-info') and second!=first,('another',first,second)
    out.append('another: '+first.replace('\n',' ')+' -> '+second.replace('\n',' ')+' / '+pg.inner_text('#view-info .done'))
    pg.click('#view-info .close'); assert pg.is_visible('#view-list')
    # 從起點列進入「你在哪裡？」
    pg.click('#btn-where'); pg.wait_for_selector('#view-where:not([hidden]) #manual-q'); noflow('#view-where')
    assert pg.is_visible('#btn-search') and pg.inner_text('#btn-search')=='搜尋'
    pg.fill('#manual-q','沒有這個站'); assert '按上面的「搜尋」' in pg.inner_text('#where-list')
    pg.fill('#manual-q','台北'); assert '台北車站' in pg.inner_text('#where-list') and '符合「台北」' in pg.inner_text('#where-h')
    pg.click('#view-where .close'); assert pg.is_visible('#view-list')
    out.append('errors: '+str(errs))
    assert not errs,errs
    # 定位被拒絕：出現「你在哪裡？」整頁；輸入地點後以它為起點；重新開啟不再要求定位
    ctx2=b.new_context(viewport={'width':390,'height':844},timezone_id='Asia/Taipei')
    ctx2.add_init_script("window.__geoCalls=0;navigator.geolocation.getCurrentPosition=function(ok,err){window.__geoCalls++;setTimeout(function(){err({code:1})},10)}")
    p2=ctx2.new_page(); errs2=[]; p2.on('pageerror',lambda e:errs2.append(str(e)))
    p2.route('**/api/interpreter',lambda r:r.fulfill(status=200,content_type='application/json',body=fake))
    p2.route('**/data/**',lambda r:r.fulfill(status=404,body=''))
    p2.route('**/tile.openstreetmap.org/**',lambda r:r.fulfill(status=204,body=''))
    p2.route('https://fonts.googleapis.com/**',lambda r:r.fulfill(status=200,content_type='text/css',body=''))
    p2.route('**/nominatim.openstreetmap.org/**',lambda r:r.fulfill(status=200,content_type='application/json',body='[]'))
    p2.goto('http://127.0.0.1:8765/index.html')
    p2.wait_for_selector('#view-where:not([hidden]) #manual-q',timeout=15000)
    out.append('denied: '+p2.inner_text('#where-state')+' / '+p2.inner_text('#view-where h2'))
    assert '沒有定位權限' in p2.inner_text('#where-state')
    p2.fill('#manual-q','不存在的地方xyz'); p2.press('#manual-q','Enter')
    p2.wait_for_function("document.querySelector('#where-msg').textContent.indexOf('找不到')===0",timeout=10000)
    p2.fill('#manual-q','西門站'); p2.press('#manual-q','Enter')
    p2.wait_for_function("!document.querySelector('#view-list').hidden && document.querySelector('#notice').textContent.indexOf('以「西門」為起點')===0",timeout=10000)
    p2.wait_for_function("document.querySelectorAll('#rows li button').length>0 || document.querySelector('#hero .hero')",timeout=15000)
    out.append('manual: '+p2.inner_text('#notice')+' / pill '+p2.inner_text('#loc-name'))
    assert p2.inner_text('#loc-name')=='西門'
    assert p2.evaluate("window.__geoCalls")==1
    p2.reload(); p2.wait_for_selector('#view-where:not([hidden]) #manual-q',timeout=15000)
    assert p2.evaluate("window.__geoCalls")==0,'asked again after denial'
    out.append('reopen after denial: geo calls = 0, state = '+p2.inner_text('#where-state'))
    assert '上次沒有開啟定位' in p2.inner_text('#where-state')
    p2.click('#view-where .w-here'); time.sleep(.3)
    assert p2.evaluate("window.__geoCalls")==1
    p2.click('#view-where .pill >> nth=1'); p2.wait_for_function("!document.querySelector('#view-list').hidden")
    assert p2.inner_text('#loc-name')=='西門'
    out.append('errors2: '+str(errs2))
    assert not errs2,errs2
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
    # 擠在一起的地點：每個有回報的都點得到，我的位置點不被標記蓋住；即時查詢有進度提示
    cl=[]
    for i in range(9):
        t={'name':'擠%d'%i,'amenity':'cafe','opening_hours':'24/7'}
        if i==8: t['addr:street']='非常非常長的路名一段二段三段四段五段六段'; t['addr:housenumber']='123之4'
        cl.append({'type':'node','id':100+i,'lat':25.0478+0.00004*(i%3-1)+(0.0006 if i==8 else 0),'lon':121.517+0.00004*(i//3-1),'tags':t})
    cl.append({'type':'node','id':200,'lat':25.0478,'lon':121.5176,'tags':{'name':'擠同名','amenity':'cafe','addr:street':'非常非常長的路名一段二段三段四段五段六段七段','addr:housenumber':'99'}})
    cl.append({'type':'node','id':201,'lat':25.0478,'lon':121.5179,'tags':{'name':'擠同名','amenity':'cafe','addr:street':'另一條也很長很長很長很長很長很長的路','addr:housenumber':'7'}})
    fake3=json.dumps({'elements':cl})
    for vp in ((375,812),(390,844)):
        ctx3=b.new_context(viewport={'width':vp[0],'height':vp[1]},timezone_id='Asia/Taipei')
        ctx3.add_init_script("(function(){var f=window.fetch;window.fetch=function(u,o){return String(u).indexOf('interpreter')>=0?new Promise(function(r){setTimeout(r,1500)}).then(function(){return f(u,o)}):f(u,o)}})()")
        p3=ctx3.new_page(); errs3=[]; p3.on('pageerror',lambda e:errs3.append(str(e)))
        p3.route('**/api/interpreter',lambda r:r.fulfill(status=200,content_type='application/json',body=fake3))
        p3.route('**/data/**',lambda r:r.fulfill(status=404,body=''))
        p3.route('**/tile.openstreetmap.org/**',lambda r:r.fulfill(status=204,body=''))
        p3.route('https://fonts.googleapis.com/**',lambda r:r.fulfill(status=200,content_type='text/css',body=''))
        p3.goto('http://127.0.0.1:8765/index.html?at=25.0478,121.517,%E6%B8%AC%E8%A9%A6%E9%BB%9E')
        p3.wait_for_selector('#loading[data-remote=true]',timeout=5000)
        load_txt=p3.inner_text('#loading'); assert '測試點' in load_txt and '最多再等' in load_txt and p3.is_visible('#loading .bar'),load_txt
        p3.wait_for_selector('#hero .hero',timeout=10000)
        p3.click('text=載入範例回報'); time.sleep(.4)
        order=p3.evaluate(ORDER_JS)
        mk=check_map(p3,'cluster %d'%vp[0],order[:MAP_MAX])
        assert mk['me'] and mk['plus']>=1,(vp,mk)
        cut=p3.evaluate("[].filter.call(document.querySelectorAll('#rows .sub'),function(s){var b=s.querySelector('.sub-b');return b.getBoundingClientRect().right>s.parentNode.getBoundingClientRect().right+1||b.scrollWidth>b.clientWidth+1}).length")
        assert cut==0,('walk time cut',vp,cut)
        ov=p3.evaluate("[document.querySelector('#view-list').scrollWidth,document.querySelector('#view-list').clientWidth]"); assert ov[0]<=ov[1],ov
        p3.screenshot(path='/tmp/5_cluster_%d.png'%vp[0])
        assert not errs3,errs3
        out.append('cluster %dx%d: 地圖畫 %d 家（%d 個標記、收進 +N 的 %d 家），互不重疊、都點得到，我的位置沒被蓋住；載入提示：%s'%(vp[0],vp[1],len(mk['ids']),len(mk['heads']),mk['plus'],load_txt.replace('\n',' / ')[:60]))
        ctx3.close()
    # 密集情況：同一個路口 15 家（其中 3 家在同一個點），外圍再放 9 家
    dn=[]
    for i in range(15):
        same=i>=12
        dn.append({'type':'node','id':300+i,'lat':25.0478+(0.00012 if same else 0.00005*(i%4-1.5)),'lon':121.517+(0.00030 if same else 0.00005*(i//4-1)),'tags':{'name':'路口%d'%i,'amenity':'cafe','opening_hours':'24/7'}})
    for i in range(9):
        dn.append({'type':'node','id':400+i,'lat':25.0478+0.0011*((i%3)-1)+0.0003,'lon':121.517+0.0012*((i//3)-1)+0.0004,'tags':{'name':'外圍%d'%i,'shop':'convenience','opening_hours':'24/7'}})
    fake5=json.dumps({'elements':dn})
    ctx5=b.new_context(viewport={'width':375,'height':812},timezone_id='Asia/Taipei')
    p5=ctx5.new_page(); errs5=[]; p5.on('pageerror',lambda e:errs5.append(str(e)))
    p5.route('**/api/interpreter',lambda r:r.fulfill(status=200,content_type='application/json',body=fake5))
    p5.route('**/data/**',lambda r:r.fulfill(status=404,body=''))
    p5.route('**/tile.openstreetmap.org/**',lambda r:r.fulfill(status=204,body=''))
    p5.route('https://fonts.googleapis.com/**',lambda r:r.fulfill(status=200,content_type='text/css',body=''))
    p5.goto('http://127.0.0.1:8765/index.html?at=25.0478,121.517,%E6%B8%AC%E8%A9%A6%E8%B7%AF%E5%8F%A3')
    p5.wait_for_selector('#hero .hero',timeout=25000)
    total=p5.locator('#rows .row').count()+1; assert total==24,total
    # 沒有回報時：地圖只畫前 8 家，用中性標記
    mk=check_map(p5,'dense none',p5.evaluate(ORDER_JS)[:MAP_MAX]); assert p5.locator('.mk--none').count()==len(mk['heads'])
    p5.click('text=載入範例回報')
    seen={}
    for key in ('best','cold','enter','near'):
        p5.click('label[for=sort-%s]'%key)
        order=p5.evaluate(ORDER_JS)
        mk=check_map(p5,'dense '+key,order[:MAP_MAX])
        assert mk['sel']==order[0],('hero is not the big marker',key,mk['sel'],order[0])
        seen[key]=tuple(sorted(mk['ids']))
        if key=='best': p5.screenshot(path='/home/claude/map-dense-375.png')
    assert len(set(seen.values()))>=2,('map does not follow sort',seen)
    out.append('dense: 24 家只畫 %d 家；四種排序地圖都等於主卡加清單前幾名，共 %d 種不同組合'%(MAP_MAX,len(set(seen.values()))))
    # 點有 +N 的標記：放大；放到最大還分不開就列出來選
    p5.click('label[for=sort-best]'); mk=check_map(p5,'dense best again')
    steps=0; menu=False
    for _ in range(8):
        g=p5.locator('.leaflet-marker-icon.mk-wrap:has(.mk-more)')
        if g.count()==0: break
        box=g.first.locator('.mk').bounding_box(); p5.mouse.click(box['x']+box['width']/2,box['y']+box['height']/2); steps+=1
        time.sleep(1.1)
        if p5.locator('#pick-menu').count(): menu=True; break
        mk=check_map(p5,'dense zoom %d'%steps)
    assert steps>=1,'no group to expand'
    assert menu,'同一個點的幾家放到最大也分不開，應該要出現選單'
    n_pick=p5.locator('#pick-menu .pick-row').count(); assert n_pick>=2,n_pick
    p5.screenshot(path='/home/claude/map-dense-menu-375.png')
    pick_name=p5.locator('#pick-menu .pick-row .pick-name').first.inner_text()
    p5.locator('#pick-menu .pick-row').first.click(); p5.wait_for_selector('#view-info:not([hidden])')
    assert p5.inner_text('#view-info .place-name')==pick_name
    out.append('dense expand: 點 +N 放大 %d 次後出現選單（%d 家），選「%s」開到它的地點資訊'%(steps,n_pick,pick_name))
    # 點清單裡不在前幾名的一列：那一家要變成地圖上的選取標記
    p5.click('#view-info [aria-label=回到清單]')
    p5.wait_for_selector('#view-list:not([hidden])')
    last=p5.locator('#rows .row').last; last_id=last.get_attribute('data-id'); last.scroll_into_view_if_needed(); last.click()
    p5.wait_for_selector('#view-info:not([hidden])'); time.sleep(.9)
    mk=p5.evaluate(MARKER_JS); assert mk['sel']==last_id and len(mk['ids'])<=MAP_MAX,(mk['sel'],last_id)
    assert not errs5,errs5
    out.append('list row -> map: 清單最後一列（%s）點下去就是地圖上的選取標記'%last_id)
    ctx5.close()
    # 即時查詢失敗：說明原因，給「再試一次／改選其他地點」
    ctx4=b.new_context(viewport={'width':375,'height':812},timezone_id='Asia/Taipei')
    p4=ctx4.new_page(); errs4=[]; p4.on('pageerror',lambda e:errs4.append(str(e)))
    calls=[]
    def fail(r): calls.append(r.request.url); r.fulfill(status=502,body='bad gateway')
    p4.route('**/api/interpreter',fail)
    p4.route('**/data/**',lambda r:r.fulfill(status=404,body=''))
    p4.route('**/tile.openstreetmap.org/**',lambda r:r.fulfill(status=204,body=''))
    p4.route('https://fonts.googleapis.com/**',lambda r:r.fulfill(status=200,content_type='text/css',body=''))
    t0=time.time()
    p4.goto('http://127.0.0.1:8765/index.html?at=25.0143,121.4627,%E6%9D%BF%E6%A9%8B%E8%BB%8A%E7%AB%99')
    p4.wait_for_selector('#load-error',timeout=25000)
    took=time.time()-t0
    etxt=p4.inner_text('#load-error')
    assert '板橋車站' in etxt and p4.is_visible('#btn-retry') and p4.is_visible('#btn-other') and len(calls)==3,(etxt,calls)
    n=len(calls); p4.click('#btn-retry'); p4.wait_for_selector('#load-error',timeout=25000); assert len(calls)>n
    p4.click('#btn-other'); p4.wait_for_selector('#view-where:not([hidden]) #manual-q')
    assert not errs4,errs4
    out.append('remote fail: %.1fs 後顯示「%s」，再試一次與改選其他地點都可用'%(took,etxt.split('\n')[0]))
    ctx4.close()
    b.close()
srv.shutdown()
print('\n'.join(out))
