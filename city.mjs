import {agents, shops, names, items, rules, piece, advance, confirmationText} from './model.mjs'

const people = [...agents,'person']
const wallet = owner => 'wallet-' + owner
const till = site => 'till-' + site
const gold = '#f4b728', blue = '#acd6ff', wire = '#606979'
const mint = '#65e4bf'
const svg = (tag, attrs, parent, text) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg',tag)
  for (const [key,value] of Object.entries(attrs)) el.setAttribute(key,value)
  if (text !== undefined) el.textContent = text
  parent.append(el)
  return el
}

// All paths are anchored to object centers.
export function layout(phone) {
  const positions = phone ? {
    scammer:[317,318], zcash:[71,451], pay:[195,451], bnb:[319,451]
  } : {
    scammer:[532,103], zcash:[532,321], pay:[764,321], bnb:[764,557]
  }
  people.forEach((owner,i) => {
    positions[owner] = phone ? i===3 ? [73,318] : [71+124*i,60] : [102,105+159*i]
    positions[wallet(owner)] = phone ? i===3 ? [195,318] : [71+124*i,186] : [303,105+159*i]
  })
  shops.forEach((site,i) => {
    positions[site] = phone ? [71+124*i,764] : [1130,105+216*i]
    positions[till(site)] = phone ? [71+124*i,626] : [970,105+216*i]
  })
  const P = positions
  const through = (a,b,...via) => [P[a], ...via, P[b]]
  const check = owner => through(owner,wallet(owner))
  const send = owner => {
    const w = wallet(owner), [x,y] = P[w]
    if (phone) return owner === 'person' ? through(w,'zcash',[133,389],[71,389])
      : through(w,'zcash',[x,256],[133,256],[133,389],[71,389])
    return through(w,'zcash',[418, y + (321-y)*.46])
  }
  const service = through('zcash','pay')
  // Leave the whole caption below the shared service clear of moving coins.
  const confirm = site => phone ? through('pay',till(site),[263,451],[263,556],[P[site][0],556])
    : through('pay',till(site),[880,321],[880,P[site][1]])
  const sale = site => through(till(site),site)
  const payout = site => phone ?
    through('bnb',site,[375,451],[375,696],[P[site][0]+22,696],[P[site][0]+22,742]) :
    through('bnb',site,[764,661],[1248,661],[1248,P[site][1]])
  const request = (owner,site) => {
    const [x,y] = P[owner], [tx,ty] = P[till(site)]
    if (phone) {
      const side = owner === 'support-agent' ? 375 : 15
      return through(owner,till(site),[x,owner==='person'?318:10],[side,owner==='person'?318:10],[side,573],[tx,573])
    }
    const side = people.indexOf(owner)<2 ? 22 : 698
    return through(owner,till(site),[21,y],[21,side],[901,side],[901,ty])
  }
  const delivery = (site,owner) => {
    const [x,y] = P[owner], [sx,sy] = P[site]
    if (phone) {
      const side = owner === 'support-agent' ? 361 : 29
      const top = owner === 'person' ? y : 25
      return through(site,owner,[sx,715],[side,715],[side,top],[x,top])
    }
    const side = people.indexOf(owner)<2 ? 40 : 678
    return through(site,owner,[1050,sy],[1050,side],[42,side],[42,y])
  }
  const scam = phone ? through('scammer','news-agent',[375,318],[375,10],[71,10])
    : through('scammer','news-agent',[532,22],[102,22])
  // Extend the person's permanent lines past all three shops.
  const destinations = [...shops,phone ? 'translator' : 'newspaper']
  const paths = [
    ...people.map((owner,i) => [request(owner,destinations[i]),'#b6bfce','dot']),
    ...people.map((owner,i) => [delivery(destinations[i],owner),'#377e70']),
    ...people.map(owner => [check(owner),wire]),
    ...people.map(owner => [send(owner),gold]),
    [service,gold],
    ...shops.map(site => [confirm(site),wire]),
    ...shops.map(site => [sale(site),wire]),
    [through('pay','bnb'),blue],
    ...shops.map(site => [payout(site),blue])
  ]
  const join = (...parts) => parts.flatMap((part,i) => i ? part.slice(1) : part)
  function route(e) {
    const {who,site,what} = e
    switch (what) {
      case 'request': return e.walletOnly ? check(who) : request(who,site)
      case 'checked': case 'paused': case 'cancelled': return check(e.agent ?? who)
      case 'refused': return [P[wallet(who)]]
      case 'paid': return join(send(who),service,confirm(site))
      case 'funded': return join(send('person'),send(e.to).reverse())
      case 'delivered': return delivery(who,e.buyer)
      case 'underpaid': return join(sale(who).reverse(),request(e.buyer,who).reverse())
      case 'payout': return join(through('pay','bnb'),payout(who))
      case 'message': return scam
    }
  }
  function motion(e,start,reduced) {
    const points = route(e)
    const {length,position} = travel(points)
    const ms = reduced ? 0 : Math.max(1500, length * 1000 / 140)
    return {...piece(e,start,ms),points,position}
  }
  return {positions,paths,route,motion}
}

function travel(points) {
  const distances = points.map(([x,y],i) => i ? Math.hypot(x-points[i-1][0], y-points[i-1][1]) : 0)
  const length = distances.reduce((a,b) => a+b)
  function position(f) {
    if (f === 1) return points.at(-1)
    let d = length*f
    for (let i=1;i<points.length;i++) {
      if (distances[i] && d <= distances[i]) return points[i-1].map((v,k) => v + (points[i][k]-v)*d/distances[i])
      d -= distances[i]
    }
    return points.at(-1)
  }
  return {length,position}
}

export function city(root, select) {
  const compact = matchMedia('(max-width: 680px)')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const pieces = new Set()
  let board, tracks, cargo, arrivals, phone, now=0, frame, last, playing=false
  let focusLayer, highlightTarget
  let network, pulse, badge, block, waiting = new Map(), pulseEnd = 0, confirmed, confirmedEnd = 0
  const line = (points,color,type,layer=tracks) => {
    const g = svg('g',{},layer)
    // Align the dashes along shared sections of the request paths.
    const y = points[0][1]
    const phase = phone ? 0 : y > 360 ? y : -y
    const width = phone ? 3 : 5
    for (const outline of [true,false]) {
      svg('polyline',{points:points.join(' '), stroke:outline ? '#0b0d11' : color,
        'stroke-width':outline ? width+4 : width, 'stroke-linejoin':'round',
        'stroke-dashoffset':phase, 'stroke-dasharray':type==='dot' ? phone ? '1 8' : '2 12' : 'none'},g)
    }
    return g
  }
  function object(id, art, scale, offset, title, ending, target, sub) {
    const [x,y] = board.positions[id]
    const g = svg('g',{transform:'translate('+x+' '+y+')'},root)
    if (target) {
      const open = () => select(target)
      g.setAttribute('tabindex','0')
      g.setAttribute('role','button')
      g.setAttribute('aria-label',title===names[target] ? title : title+(ending || '')+' · '+names[target])
      g.onclick = open
      g.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() }
      }
      const w = phone ? 112 : 178
      svg('rect',{x:-w/2,y:phone?-52:-75,width:w,height:offset+(phone?62:87),rx:12,class:'hit'},g)
    }
    const part = svg('g',{transform:'scale('+scale+')'},g)
    svg('use',{href:'#shadow',x:4,y:54},part)
    svg('use',{href:'#'+art},part)
    const label = svg('text',{y:offset,class:'name'},g,title)
    if (ending) svg('tspan',{fill:gold},label,ending)
    if (sub) svg('text',{y:offset+(phone?15:21),class:'sub'},g,sub)
    return {g,label}
  }
  function showWaiting() {
    badge.replaceChildren()
    const next = waiting.values().next().value?.status
    const status = confirmed ? confirmed+' confirmations'
      : next && next!=='Waiting for block' ? 'next: '+next+' confirmations' : next
    const count = waiting.size+' waiting'
    const number = block == null ? '' : 'Block '+block
    network.g.setAttribute('aria-label',[names.zcash,number,count,status].filter(Boolean).join(' · '))
    if (phone) {
      network.label.textContent = ['Zcash',number].filter(Boolean).join(' · ')
      if (number) {
        network.label.setAttribute('textLength',108)
        network.label.setAttribute('lengthAdjust','spacingAndGlyphs')
      } else network.label.removeAttribute('textLength')
    }
    const width = phone ? 114 : 248, height = phone ? 18 : 29
    function tag(y, text, fill) {
      svg('rect',{x:-width/2,y:y-height/2,width,height,rx:6,fill:'#171a21',stroke:fill},badge)
      const label = svg('text',{y:y+(phone?4:6),fill,'font-size':phone?12:18,'font-weight':600},badge,text)
      if (phone && text.length>18) {
        label.setAttribute('textLength',width-10)
        label.setAttribute('lengthAdjust','spacingAndGlyphs')
      }
    }
    if (waiting.size || (!phone && number)) tag(phone?61:132,phone ? count : [number,count].filter(Boolean).join(' · '),gold)
    if (status) tag(phone?81:165,status,confirmed?mint:gold)
  }
  function highlight(target) {
    highlightTarget = target
    focusLayer.replaceChildren()
    if (!target) return
    const approving = target === 'person'
    const [x,y] = board.positions[approving ? wallet(target) : till(target)]
    const g = svg('g',{transform:'translate('+x+' '+y+')'},focusLayer)
    const r = phone ? 43 : 65
    svg('circle',{r,stroke:gold,'stroke-width':3,fill:gold,'fill-opacity':.13,class:'glow'},g)
    const width = approving ? (phone?158:238) : (phone?94:138)
    const height = phone ? 22 : 32
    svg('rect',{x:-width/2,y:-r-height/2,width,height,rx:7,fill:gold},g)
    svg('text',{y:-r+(phone?4:6),fill:'#171a21','font-size':phone?13:19,'font-weight':700},g,
      approving ? 'Waiting for approval' : 'Checkout')
    return g
  }
  function draw() {
    phone = compact.matches
    board = layout(phone)
    root.replaceChildren()
    root.setAttribute('viewBox',phone?'0 0 390 852':'0 0 1280 720')
    tracks = svg('g',{},root)
    for (const path of board.paths) line(...path)
    for (const owner of people) {
      const person = owner==='person'
      object(owner,person?'person':'terminal',phone ? 0.45:person ? 0.83:.62,phone?59:83,names[owner],null,owner)
      object(wallet(owner),person?'phone':'wallet',phone ? 0.48:.72,phone?55:79,person?'NoirWallet':'Zenvoy',person?'':'402',owner)
    }
    object('scammer','terminal',phone ? 0.4:.55,phone?55:78,'Scammer')
    network = object('zcash','zcash',phone ? 0.50:.88,phone?46:106,phone?'Zcash':names.zcash,null,'zcash')
    pulse = svg('circle',{stroke:gold,'stroke-width':4,opacity:0,'pointer-events':'none'},network.g)
    network.g.append(network.label)
    badge = svg('g',{},network.g)
    showWaiting()
    object('pay','service',phone ? 0.49:.93,phone?59:99,'Zenvoy','Pay',null,'Shared service')
    object('bnb','account',phone ? 0.46:.75,phone?59:83,phone?'BNB Chain':'BNB Chain testnet',null,null,phone?'Testnet':'')
    for (const site of shops) {
      object(till(site),'service',phone ? 0.36:.46,phone?47:61,'Zenvoy','Pay',site,'Till')
      object(site,'kiosk',phone ? 0.49:.81,phone?64:106,names[site],null,site)
    }
    cargo = svg('g',{'aria-hidden':'true'},root)
    arrivals = svg('g',{'aria-hidden':'true'},root)
    focusLayer = svg('g',{'aria-hidden':'true'},root)
    highlight(highlightTarget)
    for (const p of pieces) {
      p.points = board.route(p.e)
      p.position = travel(p.points).position
      mount(p)
    }
    paint()
  }
  function mount(p) {
    const {e,kind,points} = p
    if (e.what === 'message') {
      p.line = line(points,'#b6bfce','dot')
    } else if (e.what === 'delivered') {
      if (!reduced.matches) p.line = line(points,mint)
      p.landed = false
    }
    const g = p.node = svg('g',{'data-kind':kind},cargo)
    const scale = (phone ? 0.65:1.15) * (kind==='coin' ? 0.68:kind==='page' ? 0.8:1)
    svg('use',{href:'#'+kind,transform:'scale('+scale+')'},g)
    if (kind==='stop') {
      const y = phone ? 53 : 78
      const width = phone ? 118 : 195
      svg('rect',{x:-width/2,y:y-(phone?13:19),width,height:phone?18:25,rx:5,fill:'#171a21'},g)
      svg('text',{class:'rule',y},g,rules[e.reason] ?? e.reason)
    }
  }
  function showArrivals() {
    arrivals.replaceChildren()
    // Keep one highlight per buyer and stack distinct items above their name.
    const received = new Map()
    for (const p of pieces) if (p.landed) {
      const {buyer,item} = p.e
      if (!received.has(buyer)) received.set(buyer,new Set())
      received.get(buyer).add(items[item] ?? item)
    }
    const width = phone ? 118 : 196, height = phone ? 18 : 27
    const offsets = phone ? [29,-31,9,-11] : [40,-44,12,-16]
    for (const [buyer,labels] of received) {
      const [x,y] = board.positions[buyer]
      const g = svg('g',{transform:'translate('+x+' '+y+')'},arrivals)
      svg('circle',{r:phone?32:49,fill:mint,'fill-opacity':.16,stroke:mint,'stroke-width':3},g)
      for (const [i,label] of [...labels].entries()) {
        const offset = offsets[i]
        svg('rect',{x:-width/2,y:offset-height/2,width,height,rx:6,fill:mint},g)
        svg('text',{y:offset+(phone?4:6),fill:'#102921','font-size':phone?11:18,'font-weight':700},g,
          'Received: '+label)
      }
    }
  }
  function remove(p) { p.node.remove(); p.line?.remove() }
  function paint() {
    const intensity = Math.max(0,(pulseEnd-now)/2000)
    pulse.setAttribute('opacity',intensity)
    pulse.setAttribute('r',(phone?39:74)*(reduced.matches ? 1 : 1.3-.3*intensity))
    if (confirmed && now >= confirmedEnd) {
      confirmed = undefined
      showWaiting()
    }
    let changed = false
    advance(pieces,now,(p,f) => {
      const [x,y] = p.position(f)
      p.node.setAttribute('transform','translate('+x+' '+y+')')
      if (p.e.what==='delivered' && f===1 && !p.landed) {
        p.line?.remove()
        p.landed = changed = true
      }
    },p => {
      if (p.landed) changed = true
      remove(p)
    })
    if (changed) showArrivals()
  }
  function active() { return pieces.size || now < pulseEnd || confirmed }
  function animate(t) {
    if (last !== undefined) now += t-last
    last = t
    paint()
    if (active()) frame = requestAnimationFrame(animate)
    else { frame = undefined; last = undefined }
  }
  function clear() {
    for (const p of pieces) remove(p)
    arrivals.replaceChildren()
    pieces.clear()
    waiting = new Map()
    pulseEnd = 0
    block = undefined
    confirmed = undefined
    showWaiting()
    paint()
    cancelAnimationFrame(frame)
    frame = last = undefined
  }
  draw()
  compact.onchange = draw
  reduced.onchange = () => {
    if (!reduced.matches) return
    for (const p of pieces) {
      if (p.e.what!=='delivered') p.end = now
      else if (!p.landed) Object.assign(p,piece(p.e,now,0))
    }
    paint()
  }
  return {
    clear, highlight,
    add(e,pending) {
      if (e.what === 'block') {
        block = e.block
        pulseEnd = now + 2000
        showWaiting()
      }
      if (e.what === 'confirmation' && e.count === e.required) {
        confirmed = confirmationText(e)
        confirmedEnd = now + 3000
      }
      if (pending && ['paid','underpaid','confirmation','payout'].includes(e.what)) {
        waiting = pending
        showWaiting()
      }
      if (e.what === 'block' || e.what === 'confirmation') {
        paint()
        if (playing && active() && !frame) frame = requestAnimationFrame(animate)
        return
      }
      if (reduced.matches && e.what!=='delivered') return
      if (e.what === 'refused') {
        for (const prior of pieces) {
          if (prior.kind === 'stop' && prior.e.who === e.who) {
            remove(prior)
            pieces.delete(prior)
          }
        }
      }
      const p = board.motion(e,now,reduced.matches)
      pieces.add(p)
      mount(p)
      paint()
      if (playing && !frame) frame = requestAnimationFrame(animate)
    },
    play(on) {
      playing = on
      cancelAnimationFrame(frame)
      frame = last = undefined
      if (on && active()) frame = requestAnimationFrame(animate)
    }
  }
}
