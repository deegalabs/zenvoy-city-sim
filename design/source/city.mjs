import fs from 'node:fs'
const D=import.meta.dirname+'/tpl/'
const rd=f=>fs.readFileSync(D+f+'.svg','utf8').replace(/<!--[\s\S]*?-->/g,'')
export const V={bevel:'#2a2e37',metal:'#5d6472',line:'#373c47',panel:'#171a21',raised:'#21252e',ink:'#0b0d11',edge:'#828b9c',g:'#f4b728',fg:'#f3f4f7',accent:'#f4b728',muted:'#adb5c4',copy:'#d1d5df',bg:'#0f1115',mono:'monospace'}
const inline=s=>s.replace(/var\(--accent, var\(--g\)\)/g,V.g).replace(/var\(--([a-z]+)\)/g,(m,k)=>{if(!V[k])throw k;return V[k]})
export const defs=inline(['objects','receipt','device','mark'].map(rd).join('\n')).replace(/\s*\n\s*/g,' ').replace(/<(\w+)([^<>]*?)\s*\/>/g,'<$1$2></$1>')
const gold=V.g,blue='#acd6ff',grey='#5d6472',red='#ff7a7a'
const U=(id,t='')=>`<use href="#${id}" transform="${t}"></use>`
const G=(p,s,c)=>`<g transform="translate(${p[0]} ${p[1]}) scale(${s})">${U('shadow','translate(4 54)')}${c}</g>`
const wallet=['bottom','core','cover'].map(i=>U(i,'scale(.42) translate(-320 -260)')).join('')
const phoneObj=`<g transform="matrix(.866 .5 -.866 .5 0 0)"><rect x="-34" y="-58" width="68" height="116" rx="10" transform="translate(6 6)" fill="${V.ink}" stroke="${V.edge}"></rect><rect x="-34" y="-58" width="68" height="116" rx="10" fill="${V.raised}" stroke="${V.edge}" stroke-width="2"></rect><rect x="-26" y="-46" width="52" height="90" rx="4" fill="#101722" stroke="${V.metal}"></rect><circle r="14" cy="-6" stroke="${gold}" stroke-width="3"></circle></g>`
const person=`<g><path d="M-34 44C-34 6-20-8 0-8S34 6 34 44C20 58-20 58-34 44Z" fill="url(#ceramic)" stroke="#e4ecf7"></path><circle cy="-32" r="21" fill="url(#ceramic)" stroke="#e4ecf7"></circle></g>`
const paper=U('receipt','scale(.68) translate(-160 -130)')
const art={na:U('terminal'),da:U('terminal'),sc:U('terminal'),pe:person,nw:wallet,dw:wallet,pw:phoneObj,zn:U('vault')+U('lid'),zp:paper,bn:U('account'),t1:paper,t2:paper,t3:paper,s1:U('kiosk'),s2:U('kiosk'),s3:U('kiosk')}
const Z=(e,c='')=>`Zenvoy<tspan fill="${gold}">${e}</tspan>${c}`
const L=(pts,c,o={})=>{const q=pts.map(p=>p.join(',')).join(' '),w=o.w||5;return `<polyline points="${q}" stroke="#05070a" stroke-width="${w+6}" stroke-linejoin="round"></polyline><polyline points="${q}" stroke="${c}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round" ${o.dash?`stroke-dasharray="${o.dash}"`:''}></polyline>`}
// point at fraction f of a path
const at=(pts,f)=>{const d=pts.slice(1).map((p,i)=>Math.hypot(p[0]-pts[i][0],p[1]-pts[i][1]));let r=f*d.reduce((a,b)=>a+b);for(let i=0;i<d.length;i++){if(r<=d[i])return[0,1].map(k=>pts[i][k]+(pts[i+1][k]-pts[i][k])*r/d[i]);r-=d[i]}return pts.at(-1)}
const cargo={coin:k=>`<g transform="scale(${.62*k})">${U('coin')}</g>`,usd:k=>`<circle r="${15*k}" fill="${blue}" stroke="#e4f2ff" stroke-width="2"></circle><text y="${5.5*k}" class="n" fill="#16304a" style="font-size:${16*k}px">$</text>`,ask:()=>`<circle r="13" fill="${V.fg}" stroke="${V.ink}" stroke-width="3"></circle><text y="5" class="n" fill="${V.ink}">?</text>`,page:k=>`<g transform="scale(${.6*k})">${U('page')}</g>`,bad:()=>`<circle r="18" fill="${V.bg}" stroke="${red}" stroke-width="3"></circle><path d="M-7-7L7 7M7-7L-7 7" stroke="${red}" stroke-width="4" stroke-linecap="round"></path>`}
const wide={w:1400,h:770,
 P:{na:[110,170],nw:[325,170],da:[110,390],dw:[325,390],pe:[110,610],pw:[325,610],sc:[590,150],zn:[590,390],zp:[835,390],bn:[835,610],t1:[1050,170],s1:[1225,170],t2:[1050,390],s2:[1225,390],t3:[1050,610],s3:[1225,610]},
 S:{na:.74,da:.74,pe:.74,nw:.84,dw:.84,pw:.74,sc:.6,zn:.88,zp:.84,bn:.64,t1:.36,t2:.36,t3:.36,s1:.72,s2:.72,s3:.72},
 T:{na:88,da:88,pe:72,nw:90,dw:90,pw:72,sc:76,zn:104,zp:84,bn:70,t1:52,t2:52,t3:52,s1:86,s2:86,s3:86}}
wide.R={ask1:[[110,170],[110,42],[1050,42],[1050,170]],ask3:[[110,610],[110,738],[1050,738],[1050,610]],na:[[110,170],[325,170]],da:[[110,390],[325,390]],pe:[[110,610],[325,610]],nz:[[325,170],[455,255],[590,390]],dz:[[325,390],[590,390]],pz:[[325,610],[455,525],[590,390]],zp:[[590,390],[835,390]],pb:[[835,390],[835,610]],
 g1:[[835,390],[950,390],[950,170],[1050,170]],g2:[[835,390],[1050,390]],g3:[[835,390],[950,390],[950,610],[1050,610]],i1:[[1050,170],[1225,170]],i2:[[1050,390],[1225,390]],i3:[[1050,610],[1225,610]],
 u1:[[835,610],[835,722],[1345,722],[1345,170],[1225,170]],u2:[[835,610],[835,722],[1345,722],[1345,390],[1225,390]],u3:[[835,610],[835,722],[1345,722],[1345,610],[1225,610]],bad:[[325,170],[590,150]]}
// ask3 runs one row lower than the payout line
wide.R.ask3=[[110,610],[110,752],[1050,752],[1050,610]]
const phone={w:390,h:960,
 P:{na:[68,84],da:[195,84],pe:[322,84],nw:[68,222],dw:[195,222],pw:[322,222],sc:[72,400],zn:[195,385],zp:[195,560],bn:[318,560],s1:[68,800],s2:[195,800],s3:[322,800]},
 S:{na:.46,da:.46,pe:.5,nw:.5,dw:.5,pw:.48,sc:.42,zn:.56,zp:.54,bn:.42,s1:.5,s2:.5,s3:.5},
 T:{na:60,da:60,pe:54,nw:62,dw:62,pw:58,sc:56,zn:72,zp:62,bn:52,s1:66,s2:66,s3:66}}
phone.R={ask1:[[68,84],[13,84],[13,800],[68,800]],ask3:[[322,84],[377,84],[377,800],[322,800]],na:[[68,84],[68,222]],da:[[195,84],[195,222]],pe:[[322,84],[322,222]],nz:[[68,222],[68,318],[150,318],[195,385]],dz:[[195,222],[195,385]],pz:[[322,222],[322,318],[240,318],[195,385]],zp:[[195,385],[195,560]],pb:[[195,560],[318,560]],
 g1:[[195,560],[195,672],[56,672],[56,800]],g2:[[195,560],[195,800]],g3:[[195,560],[195,672],[310,672],[310,800]],u1:[[318,560],[318,700],[84,700],[84,800]],u2:[[318,560],[318,700],[211,700],[211,800]],u3:[[318,560],[318,700],[334,700],[334,800]],bad:[[68,222],[68,400]]}
const names={na:['News agent','buys articles'],da:['Data agent','buys prices all day'],pe:['A person','needs a translation'],nw:[Z('402'),'checks the rules'],dw:[Z('402'),'has a 24-hour limit'],pw:['NoirWallet','the person approves'],sc:['Scammer','asks for the money'],zn:['Zcash network','private ZEC'],zp:[Z('Pay'),'one service for all shops'],bn:['BNB Chain testnet','test dollars'],t1:['Till','names the price'],t2:['Till','names the price'],t3:['Till','names the price'],s1:['Newspaper','sells articles'],s2:['Data shop','sells price tables'],s3:['Translator','sells translations']}
const short={na:'buys articles',da:'buys prices',pe:'buys text',nw:'checks rules',dw:'has a limit',pw:'they approve',sc:'wants money',zn:'private ZEC',zp:'one for all',bn:'test dollars',s1:'articles',s2:'prices',s3:'translations'}
const col={nz:gold,dz:gold,pz:gold,pb:blue,u1:blue,u2:blue,u3:blue,bad:red,ask1:'#c3cad6',ask3:'#c3cad6'}
const order=['ask1','ask3','na','da','pe','nz','dz','pz','zp','g1','g2','g3','i1','i2','i3','pb','u1','u2','u3']
// n: objects lit, r: routes lit, c: pieces that travel [kind, route, start, end, still position]
export const scenes=[
 {k:'Scene1',t:'An agent buys an article. Its wallet checks the rules first.',s:11,name:'The purchase',n:['na','nw','zn','zp','t1','s1'],r:['ask1','na','nz','zp','g1','i1'],c:[['ask','ask1',0,1,.42],['coin','nz',0,1,.5]],box:{n:'nw',h:'Rules',ok:['Known shop','Right address','Price in range','Under the limit']}},
 {k:'Scene2',t:'A person pays the same way, from their own wallet.',s:9,name:'The person',n:['pe','pw','zn','zp','t3','s3'],r:['ask3','pe','pz','zp','g3','i3'],c:[['ask','ask3',0,1,.42],['coin','pz',0,1,.55]],box:{n:'pw',h:'Approve this payment?',ok:['The person said yes']}},
 {k:'Scene3',t:'The shop would receive test dollars on BNB Chain. The buyer did not wait.',s:10,name:'The payout',n:['zn','zp','bn','t1','s1','t3','s3'],r:['zp','pb','u1','u3','i1','i3'],c:[['usd','u1',0,1,.72],['usd','u3',0,1,.42]],box:{n:'zp',h:'Payment check',ok:['Seen on Zcash','3 blocks deep']}},
 {k:'Scene4',t:'The 24-hour limit is reached. The wallet stops.',s:7,name:'The limit',n:['da','dw'],r:['da'],c:[],stop:'dz',box:{n:'dw',h:'24-hour limit',bar:1,no:['Limit reached']}},
 {k:'Scene5',t:'The agent is hijacked and asks to pay a scammer. The wallet refuses.',s:12,name:'The attack',n:['na','nw','sc'],r:['na','bad'],c:[],stop:'bad',hijack:1,box:{n:'nw',h:'Rules',no:['Not on the list'],ok:['Key stays inside','Limits unchanged']}},
 {k:'Scene6',t:'The scammer got nothing.',s:5,name:'The result',n:Object.keys(names),r:[...order,'bad'],c:[['coin','pz',0,1,.5],['usd','u2',0,1,.72]],stop:'bad',calm:1},
]
const box=(b,M,ph)=>{const[x,y]=M.P[b.n],lines=[...(b.no||[]).map(t=>[t,0]),...(b.ok||[]).map(t=>[t,1])]
 const ph_w=b.n=='pw'?174:b.no&&b.n=='nw'?146:132
 const w=ph?ph_w:b.n=='pw'?212:178,h=44+(b.bar?22:0)+lines.length*24,edge=b.no?red:gold
 const [bx,by]=ph?(b.n=='nw'?(b.no?[128,150]:[3,346]):b.n=='dw'?[252,166]:b.n=='pw'?[102,184]:[5,512]):(b.n=='nw'?(b.no?[236,302]:[448,72]):b.n=='dw'?[x+92,y-64]:b.n=='pw'?[x+84,y-30]:[x-89,y-92-h])
 let s=`<g transform="translate(${bx} ${by})"><rect width="${w}" height="${h}" rx="10" fill="${V.raised}" stroke="${edge}" stroke-width="2"></rect><text x="14" y="26" class="n" style="text-anchor:start">${b.h}</text>`,yy=50
 if(b.bar){s+=`<rect x="14" y="38" width="${w-28}" height="10" rx="5" fill="${red}"></rect>`;yy+=22}
 for(const[t,ok]of lines){s+=`<path d="${ok?'M15 -5l4 4 8-9':'M16-10l9 9M25-10l-9 9'}" transform="translate(0 ${yy})" stroke="${ok?gold:red}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"></path><text x="36" y="${yy}" class="d" style="text-anchor:start">${t}</text>`;yy+=24}
 return s+'</g>'}
let uid=0
export function city({scene=null,ph=false,anim=false,own=true}={}){
 const M=ph?phone:wide,sc=scene,lit=k=>!sc||sc.n.includes(k),lr=k=>!sc||sc.r.includes(k)
 const has=order.filter(k=>M.R[k]),dim=.2
 const line=k=>`<g opacity="${lr(k)?1:dim}">${L(M.R[k],lr(k)?(col[k]||(sc?'#9aa4b5':grey)):grey,{w:ph?4:5,dash:k.startsWith('ask')?'2 12':''})}</g>`
 let s=has.filter(k=>!lr(k)).map(line).join('')+has.filter(lr).map(line).join('')
 if(!sc||sc.r.includes('bad'))s+=L(M.R.bad,red,{w:4,dash:'3 11'})
 if(sc?.k=='Scene4')s+=L([M.R.dz[0],at(M.R.dz,ph?.72:.46)],red,{w:ph?4:5})
 for(const k in M.P){if(!art[k]||(k=='sc'&&sc?.k=='Scene1'))continue;const c=k=='sc'?red:k=='na'&&sc?.hijack?red:'',[x,y]=M.P[k],ty=y+M.T[k]
  s+=`<g opacity="${lit(k)?1:.26}">${c&&lit(k)?`<ellipse cx="${x}" cy="${y+18}" rx="${120*M.S[k]}" ry="${64*M.S[k]}" fill="${red}" opacity=".2" stroke="${red}" stroke-width="2"></ellipse>`:''}${k=='nw'&&sc?.calm?`<ellipse cx="${x}" cy="${y+20}" rx="${125*M.S[k]}" ry="${72*M.S[k]}" stroke="${gold}" stroke-width="3"></ellipse>`:''}${G(M.P[k],M.S[k],art[k])}<text x="${x}" y="${ty}" class="n"${c?` fill="${c}"`:''}>${k=='na'&&sc?.hijack?(ph?'Hijacked':'Hijacked agent'):ph&&k=='bn'?'BNB testnet':names[k][0]}</text><text x="${x}" y="${ty+(ph?15:18)}" class="d">${ph?short[k]:k=='na'&&sc?.hijack?'follows the scammer':names[k][1]}</text></g>`}
 const mv=sc?sc.c:[['coin','nz',0,1,.45],['coin','pz',0,1,.45],['usd','u1',0,1,.62]]
 for(const[kind,r,a,b,p]of mv){const q=M.R[r],m=cargo[kind](ph?.8:1),d='M'+q.map(p=>p.join(' ')).join('L')
  const pt=at(q,p);s+=anim?`<g><animateMotion dur="${kind=='ask'?4.5:3.6}s" repeatCount="indefinite" path="${d}"></animateMotion>${m}</g>`:`<g transform="translate(${pt.map(n=>n.toFixed(1)).join(' ')})">${m}</g>`}
 if(!sc||sc.stop){const q=M.R[sc?sc.stop:'bad'],p=at(q,sc?.stop=='dz'?(ph?.72:.46):ph?.62:.5);s+=`<g transform="translate(${p[0]} ${p[1]}) scale(${ph?.8:1})">${cargo.bad()}</g>`}
 if(sc?.box)s+=box(sc.box,M,ph)
 const id='ct'+(++uid),label=sc?sc.t:'The city: two agents and one person pay three shops. A scammer is refused.'
 return `<svg class="city" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${M.w} ${M.h-(ph?60:0)}" fill="none" role="img" aria-labelledby="${id}"><title id="${id}">${label}</title>${own?`<defs>${defs}</defs>`:''}<g class="${ph?'cp':'cw'}">${s}</g></svg>`}
export const svgCss=`.city{display:block;width:100%;height:auto}.city .n{font-weight:600;text-anchor:middle;font-family:'DM Sans',sans-serif}.city .d{text-anchor:middle;fill:${V.copy};font-family:'DM Sans',sans-serif}.city text:not([style]):not([y="5"]){paint-order:stroke;stroke:${V.panel};stroke-width:7px;stroke-linejoin:round}.city .n:not([fill]){fill:${V.fg}}.cw .n{font-size:16px}.cw .d{font-size:14px}.cp .n{font-size:13px}.cp .d{font-size:12px}`
