from playwright.sync_api import sync_playwright
import os
OUT='/home/claude/pihub/gateway/lockscreens'
F="font-family:'Noto Color Emoji','Segoe UI','DejaVu Sans',Arial,sans-serif"
def page(body,bg,extra=''):
    return f"<html><body style=\"margin:0;width:1920px;height:1080px;overflow:hidden;background:{bg};{F};color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;{extra}\">{body}</body></html>"
imgs={}
imgs['funny-hands-off']=page("<div style='font-size:360px;line-height:1'>✋😎</div><div style='font-size:130px;font-weight:900;margin-top:20px'>HANDS OFF!</div><div style='font-size:56px;margin-top:20px;opacity:.95'>This computer is busy being awesome.</div>","linear-gradient(135deg,#ff9a3c,#ff3c8e 60%,#7b2ff7)")
imgs['funny-nothing-to-see']=page("<div style='font-size:300px'>🚶‍♂️💨</div><div style='font-size:120px;font-weight:900;margin-top:10px'>Nothing to see here.</div><div style='font-size:64px;margin-top:20px'>Please move along… 🕶️</div>","linear-gradient(160deg,#1fb6ff,#2bd9a0)")
imgs['funny-error-403']=page("<div style='font-size:250px;font-weight:900;font-family:monospace;color:#ffeb3b'>403</div><div style='font-size:96px;font-weight:800'>Permission not found.</div><div style='font-size:52px;margin-top:30px;font-family:monospace;opacity:.9'>try asking nicely 🥺 · (it will still say no)</div>","#0b2a6f","background-image:repeating-linear-gradient(0deg,rgba(255,255,255,.05) 0 2px,transparent 2px 6px)")
imgs['funny-nap-time']=page("<div style='font-size:340px'>😴💤</div><div style='font-size:120px;font-weight:900'>Shhh. Nap time.</div><div style='font-size:56px;margin-top:20px'>This computer will wake up when its boss says so. 🛏️</div>","radial-gradient(circle at 50% 40%,#5b4bd6,#1a1450)")
imgs['serious-restricted']=page("<div style='font-size:200px'>🔒</div><div style='font-size:120px;font-weight:800;letter-spacing:14px;margin-top:10px'>ACCESS RESTRICTED</div><div style='width:520px;height:6px;background:#e53935;margin:36px 0'></div><div style='font-size:52px;letter-spacing:4px;opacity:.9'>AUTHORIZED USERS ONLY</div>","linear-gradient(180deg,#0f1b2d,#050a12)")
imgs['serious-locked-admin']=page("<div style='font-size:170px'>🛡️</div><div style='font-size:96px;font-weight:700;margin-top:10px'>This workstation is locked</div><div style='font-size:50px;margin-top:30px;opacity:.85;max-width:1300px;line-height:1.35'>It was locked by the administrator.<br>Please contact them to have it unlocked.</div>","linear-gradient(135deg,#16324f,#0a1626)")
imgs['serious-minimal']=page("<div style='font-size:130px'>🔐</div><div style='font-size:64px;letter-spacing:12px;margin-top:40px;font-weight:300'>LOCKED</div>","#000")
imgs['serious-gold']=page("<div style='font-size:230px'>🔑</div><div style='font-size:104px;font-weight:700;color:#f5c542;margin-top:10px;letter-spacing:6px'>SECURED</div><div style='font-size:48px;margin-top:24px;opacity:.8'>Do not power off or disconnect.</div>","radial-gradient(circle at 50% 35%,#2b2b2b,#0a0a0a)")
drip="".join(f"<div style='position:absolute;top:0;left:{x}px;width:{w}px;height:{h}px;background:#a10b0b;border-radius:0 0 {w}px {w}px'></div>" for x,w,h in [(120,36,280),(330,26,170),(560,44,360),(900,30,210),(1180,40,320),(1450,28,190),(1700,46,300)])
imgs['scary-i-see-you']=page("<div style='font-size:340px;filter:drop-shadow(0 0 40px #f00)'>👁️👁️</div><div style='font-size:150px;font-weight:900;color:#d40000;letter-spacing:10px;text-shadow:0 0 30px #600'>I SEE YOU</div>","radial-gradient(circle at 50% 45%,#2a0000,#000 70%)")
imgs['scary-not-welcome']=page("<div style='font-size:300px;filter:drop-shadow(0 0 40px #0f0)'>👻</div><div style='font-size:110px;font-weight:900;color:#cfd8dc;margin-top:10px;text-shadow:0 0 25px #000'>YOU SHOULD NOT BE HERE</div>","radial-gradient(circle at 50% 40%,#18322a,#000 72%)")
imgs['scary-bloody']=page(drip+"<div style='font-size:150px;font-weight:900;color:#e00;text-shadow:0 0 20px #400;margin-top:140px'>DON'T TOUCH</div><div style='font-size:60px;margin-top:20px;color:#bbb'>☠️ it is not safe ☠️</div>","linear-gradient(#150000,#000)","position:relative")
imgs['scary-skull']=page("<div style='font-size:380px;filter:drop-shadow(0 0 50px #fff)'>💀</div><div style='font-size:96px;font-weight:800;margin-top:10px;letter-spacing:8px;color:#e8e8e8'>TURN AROUND</div>","radial-gradient(circle,#222,#000 75%)")
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(viewport={'width':1920,'height':1080})
    for k,h in imgs.items():
        pg.set_content(h); pg.wait_for_timeout(250); pg.screenshot(path=f'{OUT}/{k}.png'); print(k, os.path.getsize(f'{OUT}/{k}.png')//1024,'KB')
    b.close()
