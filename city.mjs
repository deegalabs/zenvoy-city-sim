import {agents, shops, names, rules, piece, advance} from './model.mjs'

const people = [...agents,'person']
const wallet = owner => 'wallet-' + owner
const till = site => 'till-' + site
const gold = '#f4b728', blue = '#acd6ff', wire = '#606979'
const svg = (tag, attrs, parent, text) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg',tag)
  for (const [key,value] of Object.entries(attrs)) el.setAttribute(key,value)
  if (text !== undefined) el.textContent = text
  parent.append(el)
  return el
}

// All paths, including temporary visitor routes, are anchored to object centers.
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
    positions[site] = phone ? [71+124*i,732] : [1130,105+216*i]
    positions[till(site)] = phone ? [71+124*i,594] : [970,105+216*i]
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
  const confirm = site => phone ? through('pay',till(site),[195,524],[P[site][0],524])
    : through('pay',till(site),[880,321],[880,P[site][1]])
  const sale = site => through(till(site),site)
  const payout = site => phone ?
    through('bnb',site,[375,451],[375,664],[P[site][0]+22,664],[P[site][0]+22,710]) :
    through('bnb',site,[764,661],[1248,661],[1248,P[site][1]])
  const request = (owner,site) => {
    const [x,y] = P[owner], [tx,ty] = P[till(site)]
    if (phone) {
      const side = owner === 'support-agent' ? 375 : 15
      return through(owner,till(site),[x,owner==='person'?318:10],[side,owner==='person'?318:10],[side,541],[tx,541])
    }
    const side = people.indexOf(owner)<2 ? 22 : 698
    return through(owner,till(site),[21,y],[21,side],[901,side],[901,ty])
  }
  const scam = phone ? through('scammer','news-agent',[375,318],[375,10],[71,10])
    : through('scammer','news-agent',[532,22],[102,22])
  const paths = [
    ...agents.map((owner,i) => [request(owner,shops[i]),'#b6bfce','dot']),
    ...people.map(owner => [check(owner),wire]),
    ...people.map(owner => [send(owner),gold]),
    [service,wire],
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
      case 'delivered': case 'underpaid': return join(sale(who).reverse(),request(e.buyer,who).reverse())
      case 'payout': return join(through('pay','bnb'),payout(who))
      case 'message': return scam
    }
  }
  return {positions,paths,route}
}

function travel(points) {
  const distances = points.map(([x,y],i) => i ? Math.hypot(x-points[i-1][0], y-points[i-1][1]) : 0)
  const length = distances.reduce((a,b) => a+b)
  return f => {
    let d = length*f
    for (let i=1;i<points.length;i++) {
      if (distances[i] && d <= distances[i]) return points[i-1].map((v,k) => v + (points[i][k]-v)*d/distances[i])
      d -= distances[i]
    }
    return points.at(-1)
  }
}

export function city(root, select) {
  const compact = matchMedia('(max-width: 680px)')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const pieces = new Set()
  let board, tracks, cargo, phone, now=0, frame, last, playing=false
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
  }
  function draw() {
    phone = compact.matches
    board = layout(phone)
    root.replaceChildren()
    root.setAttribute('viewBox',phone?'0 0 390 820':'0 0 1280 720')
    tracks = svg('g',{},root)
    for (const path of board.paths) line(...path)
    for (const owner of people) {
      const person = owner==='person'
      object(owner,person?'person':'terminal',phone ? 0.45:person ? 0.83:.62,phone?59:83,names[owner],null,owner)
      object(wallet(owner),person?'phone':'wallet',phone ? 0.48:.72,phone?55:79,person?'NoirWallet':'Zenvoy',person?'':'402',owner)
    }
    object('scammer','terminal',phone ? 0.4:.55,phone?55:78,'Scammer')
    object('zcash','zcash',phone ? 0.50:.88,phone?59:106,phone?'Zcash':'Zcash network')
    object('pay','service',phone ? 0.49:.93,phone?59:99,'Zenvoy','Pay',null,'Shared service')
    object('bnb','account',phone ? 0.46:.75,phone?59:83,phone?'BNB Chain':'BNB Chain testnet',null,null,phone?'Testnet':'')
    for (const site of shops) {
      object(till(site),'service',phone ? 0.36:.46,phone?47:61,'Zenvoy','Pay',site,'Till')
      object(site,'kiosk',phone ? 0.49:.81,phone?64:106,names[site],null,site)
    }
    cargo = svg('g',{'aria-hidden':'true'},root)
    for (const p of pieces) mount(p)
    paint()
  }
  function mount(p) {
    const {e,kind} = p
    const points = board.route(e)
    p.position = travel(points)
    if (e.what === 'message' || (e.what==='request' && e.who==='person')) {
      p.line = line(points,'#b6bfce','dot')
    } else if (e.buyer === 'person') {
      p.line = line(points.slice(1),'#b6bfce','dot')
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
  function remove(p) { p.node.remove(); p.line?.remove() }
  function paint() {
    advance(pieces,now,(p,f) => {
      const [x,y] = p.position(f)
      p.node.setAttribute('transform','translate('+x+' '+y+')')
    },remove)
  }
  function animate(t) {
    if (last !== undefined) now += t-last
    last = t
    paint()
    if (pieces.size) frame = requestAnimationFrame(animate)
    else { frame = undefined; last = undefined }
  }
  function clear() {
    for (const p of pieces) remove(p)
    pieces.clear()
    cancelAnimationFrame(frame)
    frame = last = undefined
  }
  draw()
  compact.onchange = draw
  reduced.onchange = clear
  return {
    clear,
    add(e) {
      if (reduced.matches) return
      if (e.what === 'refused') {
        for (const prior of pieces) {
          if (prior.kind === 'stop' && prior.e.who === e.who) {
            remove(prior)
            pieces.delete(prior)
          }
        }
      }
      const p = piece(e,now)
      pieces.add(p)
      mount(p)
      paint()
      if (playing && !frame) frame = requestAnimationFrame(animate)
    },
    play(on) {
      playing = on
      cancelAnimationFrame(frame)
      frame = last = undefined
      if (on && pieces.size) frame = requestAnimationFrame(animate)
    }
  }
}
