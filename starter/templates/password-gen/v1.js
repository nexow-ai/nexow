// nexow:mobile-ready
// Password Generator — random passwords, passphrases and PINs with a live strength meter,
// plus a private strength checker for a password you already use.
// Randomness: crypto.getRandomValues only, with rejection sampling (no modulo bias).
// Passphrases draw from the 2048-word BIP-39 English list (exactly 11 bits per word).
// Strength = real entropy of the generator settings (passwords with "every selected type"
// are counted exactly by inclusion-exclusion with BigInt); the checker estimates a typed
// password by splitting it into its cheapest guessable pieces (common passwords, words,
// leetspeak, sequences, repeats, years) — an estimate, labelled as such.
//
// STORAGE
//   ctx.store 'recipe:<id>' -> { id, name, mode:'pw'|'pp'|'pin', opts:{…}, at }
//             Named generator settings only. A password is NEVER stored or sent anywhere.
//   ctx.state { mode, pw:{len,up,lo,dg,sy,amb}, pp:{n,sep,cap,num}, pin:{n,pat}, hideEx }
// The "This session" list lives in memory only and is gone when the widget closes; the
// password on screen is masked again whenever the app goes to the background.

const WORDS = 'abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve acid acoustic acquire across act action actor actress actual adapt add addict address adjust admit adult advance advice aerobic affair afford afraid again age agent agree ahead aim air airport aisle alarm album alcohol alert alien all alley allow almost alone alpha already also alter always amateur amazing among amount amused analyst anchor ancient anger angle angry animal ankle announce annual another answer antenna antique anxiety any apart apology appear apple approve april arch arctic area arena argue arm armed armor army around arrange arrest arrive arrow art artefact artist artwork ask aspect assault asset assist assume asthma athlete atom attack attend attitude attract auction audit august aunt author auto autumn average avocado avoid awake aware away awesome awful awkward axis baby bachelor bacon badge bag balance balcony ball bamboo banana banner bar barely bargain barrel base basic basket battle beach bean beauty because become beef before begin behave behind believe below belt bench benefit best betray better between beyond bicycle bid bike bind biology bird birth bitter black blade blame blanket blast bleak bless blind blood blossom blouse blue blur blush board boat body boil bomb bone bonus book boost border boring borrow boss bottom bounce box boy bracket brain brand brass brave bread breeze brick bridge brief bright bring brisk broccoli broken bronze broom brother brown brush bubble buddy budget buffalo build bulb bulk bullet bundle bunker burden burger burst bus business busy butter buyer buzz cabbage cabin cable cactus cage cake call calm camera camp can canal cancel candy cannon canoe canvas canyon capable capital captain car carbon card cargo carpet carry cart case cash casino castle casual cat catalog catch category cattle caught cause caution cave ceiling celery cement census century cereal certain chair chalk champion change chaos chapter charge chase chat cheap check cheese chef cherry chest chicken chief child chimney choice choose chronic chuckle chunk churn cigar cinnamon circle citizen city civil claim clap clarify claw clay clean clerk clever click client cliff climb clinic clip clock clog close cloth cloud clown club clump cluster clutch coach coast coconut code coffee coil coin collect color column combine come comfort comic common company concert conduct confirm congress connect consider control convince cook cool copper copy coral core corn correct cost cotton couch country couple course cousin cover coyote crack cradle craft cram crane crash crater crawl crazy cream credit creek crew cricket crime crisp critic crop cross crouch crowd crucial cruel cruise crumble crunch crush cry crystal cube culture cup cupboard curious current curtain curve cushion custom cute cycle dad damage damp dance danger daring dash daughter dawn day deal debate debris decade december decide decline decorate decrease deer defense define defy degree delay deliver demand demise denial dentist deny depart depend deposit depth deputy derive describe desert design desk despair destroy detail detect develop device devote diagram dial diamond diary dice diesel diet differ digital dignity dilemma dinner dinosaur direct dirt disagree discover disease dish dismiss disorder display distance divert divide divorce dizzy doctor document dog doll dolphin domain donate donkey donor door dose double dove draft dragon drama drastic draw dream dress drift drill drink drip drive drop drum dry duck dumb dune during dust dutch duty dwarf dynamic eager eagle early earn earth easily east easy echo ecology economy edge edit educate effort egg eight either elbow elder electric elegant element elephant elevator elite else embark embody embrace emerge emotion employ empower empty enable enact end endless endorse enemy energy enforce engage engine enhance enjoy enlist enough enrich enroll ensure enter entire entry envelope episode equal equip era erase erode erosion error erupt escape essay essence estate eternal ethics evidence evil evoke evolve exact example excess exchange excite exclude excuse execute exercise exhaust exhibit exile exist exit exotic expand expect expire explain expose express extend extra eye eyebrow fabric face faculty fade faint faith fall false fame family famous fan fancy fantasy farm fashion fat fatal father fatigue fault favorite feature february federal fee feed feel female fence festival fetch fever few fiber fiction field figure file film filter final find fine finger finish fire firm first fiscal fish fit fitness fix flag flame flash flat flavor flee flight flip float flock floor flower fluid flush fly foam focus fog foil fold follow food foot force forest forget fork fortune forum forward fossil foster found fox fragile frame frequent fresh friend fringe frog front frost frown frozen fruit fuel fun funny furnace fury future gadget gain galaxy gallery game gap garage garbage garden garlic garment gas gasp gate gather gauge gaze general genius genre gentle genuine gesture ghost giant gift giggle ginger giraffe girl give glad glance glare glass glide glimpse globe gloom glory glove glow glue goat goddess gold good goose gorilla gospel gossip govern gown grab grace grain grant grape grass gravity great green grid grief grit grocery group grow grunt guard guess guide guilt guitar gun gym habit hair half hammer hamster hand happy harbor hard harsh harvest hat have hawk hazard head health heart heavy hedgehog height hello helmet help hen hero hidden high hill hint hip hire history hobby hockey hold hole holiday hollow home honey hood hope horn horror horse hospital host hotel hour hover hub huge human humble humor hundred hungry hunt hurdle hurry hurt husband hybrid ice icon idea identify idle ignore ill illegal illness image imitate immense immune impact impose improve impulse inch include income increase index indicate indoor industry infant inflict inform inhale inherit initial inject injury inmate inner innocent input inquiry insane insect inside inspire install intact interest into invest invite involve iron island isolate issue item ivory jacket jaguar jar jazz jealous jeans jelly jewel job join joke journey joy judge juice jump jungle junior junk just kangaroo keen keep ketchup key kick kid kidney kind kingdom kiss kit kitchen kite kitten kiwi knee knife knock know lab label labor ladder lady lake lamp language laptop large later latin laugh laundry lava law lawn lawsuit layer lazy leader leaf learn leave lecture left leg legal legend leisure lemon lend length lens leopard lesson letter level liar liberty library license life lift light like limb limit link lion liquid list little live lizard load loan lobster local lock logic lonely long loop lottery loud lounge love loyal lucky luggage lumber lunar lunch luxury lyrics machine mad magic magnet maid mail main major make mammal man manage mandate mango mansion manual maple marble march margin marine market marriage mask mass master match material math matrix matter maximum maze meadow mean measure meat mechanic medal media melody melt member memory mention menu mercy merge merit merry mesh message metal method middle midnight milk million mimic mind minimum minor minute miracle mirror misery miss mistake mix mixed mixture mobile model modify mom moment monitor monkey monster month moon moral more morning mosquito mother motion motor mountain mouse move movie much muffin mule multiply muscle museum mushroom music must mutual myself mystery myth naive name napkin narrow nasty nation nature near neck need negative neglect neither nephew nerve nest net network neutral never news next nice night noble noise nominee noodle normal north nose notable note nothing notice novel now nuclear number nurse nut oak obey object oblige obscure observe obtain obvious occur ocean october odor off offer office often oil okay old olive olympic omit once one onion online only open opera opinion oppose option orange orbit orchard order ordinary organ orient original orphan ostrich other outdoor outer output outside oval oven over own owner oxygen oyster ozone pact paddle page pair palace palm panda panel panic panther paper parade parent park parrot party pass patch path patient patrol pattern pause pave payment peace peanut pear peasant pelican pen penalty pencil people pepper perfect permit person pet phone photo phrase physical piano picnic picture piece pig pigeon pill pilot pink pioneer pipe pistol pitch pizza place planet plastic plate play please pledge pluck plug plunge poem poet point polar pole police pond pony pool popular portion position possible post potato pottery poverty powder power practice praise predict prefer prepare present pretty prevent price pride primary print priority prison private prize problem process produce profit program project promote proof property prosper protect proud provide public pudding pull pulp pulse pumpkin punch pupil puppy purchase purity purpose purse push put puzzle pyramid quality quantum quarter question quick quit quiz quote rabbit raccoon race rack radar radio rail rain raise rally ramp ranch random range rapid rare rate rather raven raw razor ready real reason rebel rebuild recall receive recipe record recycle reduce reflect reform refuse region regret regular reject relax release relief rely remain remember remind remove render renew rent reopen repair repeat replace report require rescue resemble resist resource response result retire retreat return reunion reveal review reward rhythm rib ribbon rice rich ride ridge rifle right rigid ring riot ripple risk ritual rival river road roast robot robust rocket romance roof rookie room rose rotate rough round route royal rubber rude rug rule run runway rural sad saddle sadness safe sail salad salmon salon salt salute same sample sand satisfy satoshi sauce sausage save say scale scan scare scatter scene scheme school science scissors scorpion scout scrap screen script scrub sea search season seat second secret section security seed seek segment select sell seminar senior sense sentence series service session settle setup seven shadow shaft shallow share shed shell sheriff shield shift shine ship shiver shock shoe shoot shop short shoulder shove shrimp shrug shuffle shy sibling sick side siege sight sign silent silk silly silver similar simple since sing siren sister situate six size skate sketch ski skill skin skirt skull slab slam sleep slender slice slide slight slim slogan slot slow slush small smart smile smoke smooth snack snake snap sniff snow soap soccer social sock soda soft solar soldier solid solution solve someone song soon sorry sort soul sound soup source south space spare spatial spawn speak special speed spell spend sphere spice spider spike spin spirit split spoil sponsor spoon sport spot spray spread spring spy square squeeze squirrel stable stadium staff stage stairs stamp stand start state stay steak steel stem step stereo stick still sting stock stomach stone stool story stove strategy street strike strong struggle student stuff stumble style subject submit subway success such sudden suffer sugar suggest suit summer sun sunny sunset super supply supreme sure surface surge surprise surround survey suspect sustain swallow swamp swap swarm swear sweet swift swim swing switch sword symbol symptom syrup system table tackle tag tail talent talk tank tape target task taste tattoo taxi teach team tell ten tenant tennis tent term test text thank that theme then theory there they thing this thought three thrive throw thumb thunder ticket tide tiger tilt timber time tiny tip tired tissue title toast tobacco today toddler toe together toilet token tomato tomorrow tone tongue tonight tool tooth top topic topple torch tornado tortoise toss total tourist toward tower town toy track trade traffic tragic train transfer trap trash travel tray treat tree trend trial tribe trick trigger trim trip trophy trouble truck true truly trumpet trust truth try tube tuition tumble tuna tunnel turkey turn turtle twelve twenty twice twin twist two type typical ugly umbrella unable unaware uncle uncover under undo unfair unfold unhappy uniform unique unit universe unknown unlock until unusual unveil update upgrade uphold upon upper upset urban urge usage use used useful useless usual utility vacant vacuum vague valid valley valve van vanish vapor various vast vault vehicle velvet vendor venture venue verb verify version very vessel veteran viable vibrant vicious victory video view village vintage violin virtual virus visa visit visual vital vivid vocal voice void volcano volume vote voyage wage wagon wait walk wall walnut want warfare warm warrior wash wasp waste water wave way wealth weapon wear weasel weather web wedding weekend weird welcome west wet whale what wheat wheel when where whip whisper wide width wife wild will win window wine wing wink winner winter wire wisdom wise wish witness wolf woman wonder wood wool word work world worry worth wrap wreck wrestle wrist write wrong yard year yellow you young youth zebra zero zone zoo'.split(' ')

export async function render(ctx) {
  const root = ctx.mount
  root.classList.add('pg')
  const reduced = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches } catch { return false } })()
  const cleanups = []
  ctx.onCleanup(() => { cleanups.forEach((f) => { try { f() } catch {} }) })
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const nf = new Intl.NumberFormat('en-US')
  const nf1 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

  // ───────────────────────── palette ─────────────────────────
  const hexRgb = (h) => {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(h || '').trim())
    if (!m) return null
    let s = m[1]
    if (s.length === 3) s = s.split('').map((c) => c + c).join('')
    return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16))
  }
  const mix = (a, b, t) => {
    const x = hexRgb(a), y = hexRgb(b)
    if (!x || !y) return t < 0.5 ? a : b
    return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')
  }
  const LEVELS = [
    { name: 'Very weak', c: '#ef4444' },
    { name: 'Weak', c: '#f97316' },
    { name: 'Fair', c: '#eab308' },
    { name: 'Strong', c: '#84cc16' },
    { name: 'Very strong', c: '#22c55e' }
  ]
  const levelOf = (bits) => (bits < 28 ? 0 : bits < 40 ? 1 : bits < 60 ? 2 : bits < 80 ? 3 : 4)

  // ───────────────────────── randomness ─────────────────────────
  const buf = new Uint32Array(256)
  let bufAt = buf.length
  const rnd32 = () => { if (bufAt >= buf.length) { crypto.getRandomValues(buf); bufAt = 0 } return buf[bufAt++] }
  const randInt = (n) => { const lim = Math.floor(0x100000000 / n) * n; let x; do { x = rnd32() } while (x >= lim); return x % n }
  const pick = (s) => s[randInt(s.length)]

  // ───────────────────────── generators ─────────────────────────
  const SETS = {
    up: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    lo: 'abcdefghijklmnopqrstuvwxyz',
    dg: '0123456789',
    sy: '!@#$%^&*-_=+?.:~'
  }
  const AMBIG = /[Il1O0o]/g
  const classesOf = (o) => ['up', 'lo', 'dg', 'sy'].filter((k) => o[k]).map((k) => (o.amb ? SETS[k].replace(AMBIG, '') : SETS[k]))
  const DEF = {
    pw: { len: 20, up: true, lo: true, dg: true, sy: true, amb: false },
    pp: { n: 5, sep: '-', cap: true, num: true },
    pin: { n: 6, pat: true }
  }
  const LIM = { pw: [6, 64], pp: [3, 10], pin: [4, 12] }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
  const norm = (mode, o) => {
    const d = DEF[mode], r = { ...d, ...(o && typeof o === 'object' ? o : {}) }
    if (mode === 'pw') {
      r.len = clamp(Math.round(+r.len || d.len), ...LIM.pw)
      for (const k of ['up', 'lo', 'dg', 'sy', 'amb']) r[k] = !!r[k]
      if (!r.up && !r.lo && !r.dg && !r.sy) r.lo = true
    } else if (mode === 'pp') {
      r.n = clamp(Math.round(+r.n || d.n), ...LIM.pp)
      if (!SEPS.some((s) => s.v === r.sep)) r.sep = '-'
      r.cap = !!r.cap; r.num = !!r.num
    } else {
      r.n = clamp(Math.round(+r.n || d.n), ...LIM.pin); r.pat = !!r.pat
    }
    return r
  }
  const SEPS = [
    { v: '-', k: '-', label: 'Hyphen' }, { v: '.', k: '.', label: 'Dot' }, { v: '_', k: '_', label: 'Underscore' },
    { v: ' ', k: '␣', label: 'Space' }, { v: '#', k: '1·2', label: 'Random digits' }
  ]

  function genPassword(o) {
    const cls = classesOf(o), pool = cls.join('')
    for (let tries = 0; tries < 2000; tries++) {
      let s = ''
      for (let i = 0; i < o.len; i++) s += pick(pool)
      if (cls.every((c) => [...s].some((ch) => c.includes(ch)))) return s
    }
    return [...cls.map(pick), ...Array.from({ length: o.len - cls.length }, () => pick(pool))].join('')
  }
  const bigLog2 = (n) => {
    if (n <= 0n) return 0
    const h = n.toString(16)
    return (h.length - Math.min(13, h.length)) * 4 + Math.log2(parseInt(h.slice(0, 13), 16))
  }
  function bitsPassword(o) {
    // Count strings of length L over the pool that contain every selected class.
    const cls = classesOf(o), P = cls.reduce((a, c) => a + c.length, 0), L = BigInt(o.len)
    let total = 0n
    for (let m = 0; m < 1 << cls.length; m++) {
      let without = 0, k = 0
      cls.forEach((c, i) => { if (m & (1 << i)) { without += c.length; k++ } })
      const term = BigInt(P - without) ** L
      total += k % 2 ? -term : term
    }
    return bigLog2(total)
  }
  function genPassphrase(o) {
    const w = Array.from({ length: o.n }, () => pick(WORDS)).map((x) => (o.cap ? x[0].toUpperCase() + x.slice(1) : x))
    if (o.num) { const i = randInt(w.length); w[i] += String(randInt(10)) }
    if (o.sep !== '#') return w.join(o.sep)
    return w.reduce((a, x, i) => (i ? a + String(randInt(10)) + x : x), '')
  }
  const bitsPassphrase = (o) => o.n * 11 + (o.num ? Math.log2(10 * o.n) : 0) + (o.sep === '#' ? (o.n - 1) * Math.log2(10) : 0)
  const TOP_PINS = new Set(['1234', '0000', '1111', '1212', '7777', '1004', '2000', '4444', '2222', '6969', '9999', '3333', '5555', '6666', '1122', '1313', '8888', '4321', '2001', '1010', '123456', '654321', '121212', '112233', '159753', '696969', '147258', '123123'])
  const badPin = (s) => {
    if (/^(\d)\1+$/.test(s) || TOP_PINS.has(s)) return true
    const d = [...s].map(Number), steps = new Set(d.slice(1).map((x, i) => (x - d[i] + 10) % 10))
    if (steps.size === 1 && (steps.has(1) || steps.has(9))) return true
    if (/^(\d\d)\1+$/.test(s) || /^(\d\d\d)\1+$/.test(s)) return true
    if (s.length === 4 && /^(19[4-9]\d|20[0-3]\d)$/.test(s)) return true
    return false
  }
  function genPin(o) {
    for (let t = 0; t < 500; t++) {
      let s = ''
      for (let i = 0; i < o.n; i++) s += String(randInt(10))
      if (!o.pat || !badPin(s)) return s
    }
    return '0'.repeat(o.n)
  }
  const bitsPin = (o) => o.n * Math.log2(10) - (o.pat && o.n === 4 ? 0.12 : 0)
  const GEN = { pw: [genPassword, bitsPassword], pp: [genPassphrase, bitsPassphrase], pin: [genPin, bitsPin] }

  // ───────────────────────── checker (estimate) ─────────────────────────
  const COMMON = ('123456 password 123456789 12345678 12345 qwerty abc123 password1 111111 123123 1234567 iloveyou admin welcome ' +
    'monkey dragon letmein football baseball sunshine princess qwerty123 1q2w3e4r 000000 654321 superman trustno1 master shadow ' +
    'michael jennifer hunter ashley passw0rd starwars whatever freedom login hello charlie donald qazwsx mustang batman access ' +
    'zaq12wsx 1qaz2wsx loveme flower summer winter spring autumn secret computer internet soccer hockey jordan harley ranger ' +
    'buster thomas tigger robert daniel andrew pepper ginger cookie cheese chocolate pokemon minecraft matrix samsung google ' +
    'liverpool chelsea arsenal welcome1 admin123 changeme default guest test test123 letmein1 qwertyuiop asdfgh zxcvbnm ' +
    'password123 iloveyou1 myspace abcdef abcd1234 aa123456 666666 888888 121212 7777777 987654321 q1w2e3r4 nothing ' +
    'pass1234 love money angel blessed family purple orange banana apple rainbow butterfly').split(' ')
  const COMMON_RANK = new Map(COMMON.map((w, i) => [w, i + 1]))
  const WORDSET = new Set(WORDS)
  const EXTRA_WORDS = new Set(('love hate pass word dragon monkey tiger lion bear wolf eagle shadow ninja master killer ' +
    'baby angel devil queen king prince princess star moon sun summer winter spring cookie candy sugar honey dog cat ' +
    'mike john david chris james anna maria sarah emma admin user login secret').split(' '))
  const LEET = { '4': 'a', '@': 'a', '3': 'e', '1': 'i', '!': 'i', '0': 'o', '$': 's', '5': 's', '7': 't', '+': 't', '|': 'l', '8': 'b', '9': 'g' }
  const ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890', 'abcdefghijklmnopqrstuvwxyz']
  function analyze(pw) {
    const s = String(pw || '')
    const chars = [...s], n = chars.length
    if (!n) return null
    const has = { lo: /[a-z]/.test(s), up: /[A-Z]/.test(s), dg: /\d/.test(s), sy: /[^a-zA-Z0-9]/.test(s), uni: /[^\x00-\x7f]/.test(s) }
    const pool = (has.lo ? 26 : 0) + (has.up ? 26 : 0) + (has.dg ? 10 : 0) + (has.sy ? 33 : 0) + (has.uni ? 100 : 0)
    const cb = Math.log2(Math.max(pool, 10))
    const low = chars.map((c) => c.toLowerCase())
    const de = low.map((c) => LEET[c] || c)
    // best[i] = cheapest bits to guess the first i chars; via[i] = the piece that got there.
    const best = new Array(n + 1).fill(Infinity), via = new Array(n + 1).fill(null)
    best[0] = 0
    const relax = (i, j, bits, m) => { if (best[i] + bits < best[j]) { best[j] = best[i] + bits; via[j] = { i, ...m } } }
    for (let i = 0; i < n; i++) {
      if (best[i] === Infinity) continue
      relax(i, i + 1, cb, { t: 'char', w: chars[i] })
      for (let j = i + 3; j <= Math.min(n, i + 24); j++) {
        const raw = low.slice(i, j).join(''), dl = de.slice(i, j).join('')
        const upExtra = chars.slice(i, j).some((c) => /[A-Z]/.test(c)) ? (chars[i] === chars[i].toUpperCase() && chars.slice(i + 1, j).every((c) => c === c.toLowerCase()) ? 1 : 3) : 0
        const leetExtra = raw !== dl ? 2 : 0
        const r = COMMON_RANK.get(raw) || COMMON_RANK.get(dl)
        if (r) relax(i, j, Math.log2(r + 1) + 1 + upExtra + leetExtra, { t: 'common', w: chars.slice(i, j).join('') })
        if (j - i >= 4 && /^[a-z]+$/.test(dl) && (WORDSET.has(dl) || EXTRA_WORDS.has(dl))) relax(i, j, 11 + upExtra + leetExtra, { t: 'word', w: chars.slice(i, j).join(''), leet: !!leetExtra })
        if (j - i === 4 && /^(19|20)\d\d$/.test(raw)) relax(i, j, 7, { t: 'year', w: chars.slice(i, j).join('') })
      }
      // repeats: aaa, abab…
      let k = i + 1
      while (k < n && chars[k] === chars[i]) k++
      if (k - i >= 3) relax(i, k, cb + Math.log2(k - i), { t: 'repeat', w: chars.slice(i, k).join('') })
      // sequences on the alphabet, digits or a keyboard row (either direction)
      for (const row of ROWS) {
        for (const dir of [1, -1]) {
          let j = i, p = row.indexOf(low[i])
          if (p < 0) continue
          while (j + 1 < n && row.indexOf(low[j + 1]) === p + dir) { j++; p += dir }
          if (j - i + 1 >= 3) relax(i, j + 1, 4 + Math.log2(j - i + 1), { t: 'seq', w: chars.slice(i, j + 1).join('') })
        }
      }
    }
    const pieces = []
    for (let j = n; j > 0;) { const v = via[j]; pieces.unshift(v); j = v.i }
    const bits = best[n] + Math.log2(Math.max(1, pieces.length)) * 0.5
    const types = new Set(pieces.map((p) => p.t))
    const tips = []
    const firstW = (t) => pieces.find((p) => p.t === t)?.w
    if (types.has('common')) tips.push({ bad: true, t: `“${firstW('common')}” is a well-known password — attackers try lists like that first.` })
    if (types.has('word')) tips.push({ bad: true, t: `Contains a dictionary word (“${firstW('word')}”). A few unrelated random words beat one clever word.` })
    if (pieces.some((p) => p.leet)) tips.push({ bad: true, t: 'Swaps like @ for a or 0 for o are the first thing crackers try.' })
    if (types.has('seq')) tips.push({ bad: true, t: `Sequences like “${firstW('seq')}” are cheap to guess.` })
    if (types.has('repeat')) tips.push({ bad: true, t: `Repeated characters (“${firstW('repeat')}”) add almost nothing.` })
    if (types.has('year')) tips.push({ bad: true, t: `Years like ${firstW('year')} are easy to guess — often a birthday.` })
    if (n < 12) tips.push({ bad: true, t: `Only ${n} characters. 14 or more is a good floor for anything important.` })
    const kinds = ['lo', 'up', 'dg', 'sy'].filter((k) => has[k]).length
    if (kinds < 3 && n < 20) tips.push({ bad: true, t: 'Mix in more kinds of characters, or make it much longer.' })
    if (!tips.length) tips.push({ bad: false, t: 'No obvious patterns. Keep it unique to one account.' })
    return { bits, pieces, tips: tips.slice(0, 4) }
  }

  // ───────────────────────── time to crack ─────────────────────────
  const OFFLINE = 1e11 // guesses/second: a GPU rig against a fast, unsalted hash
  const ONLINE = 10    // guesses/second: a login form without rate limiting
  const compactYears = new Intl.NumberFormat('en-US', { notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 0 })
  function crackText(bits, rate) {
    const sec = Math.pow(2, Math.max(0, bits - 1)) / rate
    if (sec < 1) return 'Instantly'
    const units = [[60, 'second'], [60, 'minute'], [24, 'hour'], [30.44, 'day'], [12, 'month']]
    let v = sec
    for (const [div, name] of units) {
      if (v < div) { const r = Math.max(1, Math.round(v)); return `${r} ${name}${r === 1 ? '' : 's'}` }
      v /= div
    }
    if (v < 1e6) { const r = Math.max(1, Math.round(v)); return `${nf.format(r)} year${r === 1 ? '' : 's'}` }
    if (v < 1e15) return `${compactYears.format(v)} years`
    return 'Forever'
  }

  // ───────────────────────── state ─────────────────────────
  const st = ctx.state || {}
  let mode = ['pw', 'pp', 'pin', 'chk'].includes(st.mode) ? st.mode : 'pw'
  const opts = { pw: norm('pw', st.pw), pp: norm('pp', st.pp), pin: norm('pin', st.pin) }
  let hideEx = !!st.hideEx
  let reveal = true
  let current = { mode: 'pw', text: '', bits: 0 }
  let checkText = ''
  let checkRes = null
  const session = []     // { text, mode, bits, at } — memory only
  let recipes = []       // from ctx.store
  let recState = 'loading' // loading | ready | error
  let undo = null
  const persist = () => { try { ctx.setState({ mode, pw: opts.pw, pp: opts.pp, pin: opts.pin, hideEx }) } catch {} }

  // ───────────────────────── DOM ─────────────────────────
  const ic = (d, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`
  const I = {
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
    dice: '<rect x="3.5" y="3.5" width="17" height="17" rx="4"/><circle cx="8.5" cy="8.5" r=".9" fill="currentColor"/><circle cx="15.5" cy="8.5" r=".9" fill="currentColor"/><circle cx="12" cy="12" r=".9" fill="currentColor"/><circle cx="8.5" cy="15.5" r=".9" fill="currentColor"/><circle cx="15.5" cy="15.5" r=".9" fill="currentColor"/>',
    copy: '<rect x="8.5" y="8.5" width="12" height="12" rx="2.5"/><path d="M15.5 8.5V6a2.5 2.5 0 0 0-2.5-2.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M3 3l18 18"/><path d="M10.6 5.6A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.7M6.6 6.6C3.9 8.4 2.5 12 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.3-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6v.1"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    bookmark: '<path d="M6.5 3.5h11v17l-5.5-4-5.5 4z"/>',
    shield: '<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V6z"/><path d="M8.8 12l2.2 2.2 4.4-4.6"/>',
    alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.4v.1"/>',
    words: '<path d="M4 7h7M4 12h11M4 17h6M15 17h5M14 7h6"/>',
    hash: '<path d="M9 4L7 20M17 4l-2 16M4.5 9h16M3.5 15h16"/>',
    grid: '<rect x="4" y="4" width="4" height="4" rx="1"/><rect x="10" y="4" width="4" height="4" rx="1"/><rect x="16" y="4" width="4" height="4" rx="1"/><rect x="4" y="10" width="4" height="4" rx="1"/><rect x="10" y="10" width="4" height="4" rx="1"/><rect x="16" y="10" width="4" height="4" rx="1"/><rect x="10" y="16" width="4" height="4" rx="1"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>'
  }
  const MODES = [
    { k: 'pw', label: 'Password' }, { k: 'pp', label: 'Passphrase' }, { k: 'pin', label: 'PIN' }, { k: 'chk', label: 'Check' }
  ]
  const MODE_ICON = { pw: I.hash, pp: I.words, pin: I.grid }

  const app = document.createElement('div')
  app.id = 'pg-app'
  app.innerHTML = `<style>${CSS()}</style>
    <div class="scroll" data-r="scroll">
      <header class="top">
        <div class="brand"><span class="logo">${ic(I.lock)}</span><div><h1>Passwords</h1><p>Generated on this device</p></div></div>
        <button class="ib" data-act="info" aria-label="How strength is measured">${ic(I.info)}</button>
      </header>
      <section class="hero" data-r="hero">
        <div class="hero-top"><span class="tag" data-r="tag"></span><button class="ib eye" data-act="reveal" aria-label="Show or hide">${ic(I.eye)}</button></div>
        <div class="pw" data-r="pw"></div>
        <div class="meter" data-r="meter"><i></i><i></i><i></i><i></i><i></i></div>
        <div class="stats">
          <div class="stat"><b data-r="lvl">—</b><span>Strength</span></div>
          <div class="stat"><b><span data-r="bits">0</span><small> bits</small></b><span>Entropy</span></div>
          <div class="stat"><b data-r="crack">—</b><span data-r="crackL">Offline crack</span></div>
        </div>
        <div class="acts" data-r="acts">
          <button class="regen" data-act="regen" aria-label="New password">${ic(I.dice)}</button>
          <button class="copy" data-act="copy">${ic(I.copy, 'c1')}${ic(I.check, 'c2')}<span>Copy</span></button>
        </div>
      </section>
      <nav class="seg" data-r="seg" role="tablist">${MODES.map((m) => `<button role="tab" data-mode="${m.k}">${m.label}</button>`).join('')}<span class="seg-ink"></span></nav>
      <section class="card opts" data-r="opts"></section>
      <section class="card" data-r="recipes"></section>
      <section class="card" data-r="session"></section>
      <p class="foot">${ic(I.shield)}<span>Randomness comes from your device’s <b>crypto.getRandomValues</b>. Passwords are never saved or sent — recipes only remember settings.</span></p>
    </div>
    <div class="scrim" data-r="scrim"></div>
    <div class="sheet" role="dialog" aria-modal="true" data-r="sheet"><div class="grab"></div><div class="sheet-body" data-r="sheetBody"></div></div>
    <div class="toast" data-r="toast" role="status"></div>
    <input class="sr" data-r="copybox" tabindex="-1" aria-hidden="true" readonly>`
  root.replaceChildren(app)
  const $ = (r) => app.querySelector(`[data-r="${r}"]`)
  const R = {}
  for (const k of ['scroll', 'hero', 'tag', 'pw', 'meter', 'lvl', 'bits', 'crack', 'acts', 'seg', 'opts', 'recipes', 'session', 'scrim', 'sheet', 'sheetBody', 'toast', 'copybox', 'crackL']) R[k] = $(k)

  function applyVars() {
    const dark = !!ctx.theme?.dark
    const c = ctx.theme?.colors || {}
    const bg0 = hexRgb(c.background) ? c.background : dark ? '#0a0a0a' : '#ffffff'
    const tx = hexRgb(c.text) ? c.text : dark ? '#e5e5e5' : '#171717'
    const ac = dark ? '#f472b6' : '#db2777'
    const bg = dark ? mix(bg0, '#2a1030', 0.18) : mix(bg0, '#f3e8f0', 0.55)
    const v = {
      '--bg': bg,
      '--sf': dark ? mix(bg0, '#ffffff', 0.06) : '#ffffff',
      '--sf2': dark ? mix(bg0, '#ffffff', 0.1) : mix('#ffffff', '#5b2149', 0.05),
      '--tx': tx,
      '--mu': mix(tx, bg, 0.45),
      '--hair': dark ? mix(bg0, tx, 0.13) : mix('#ffffff', tx, 0.09),
      '--ac': ac,
      '--ac-soft': dark ? mix(bg0, ac, 0.2) : mix('#ffffff', ac, 0.12),
      '--ac-ink': dark ? '#1d0714' : '#ffffff',
      '--ink': dark ? '#17121e' : '#1a1424',
      '--ink-edge': dark ? mix(bg0, tx, 0.16) : 'transparent',
      '--seg-ink': dark ? mix(bg0, '#ffffff', 0.2) : '#ffffff',
      '--key': dark ? mix(bg0, '#ffffff', 0.09) : '#ffffff',
      '--key-edge': dark ? mix(bg0, '#000000', 0.5) : mix('#ffffff', '#5b2149', 0.2),
      '--shadow': dark ? 'none' : '0 1px 2px rgba(60,20,50,.05), 0 8px 22px rgba(60,20,50,.08)',
      '--border': dark ? `1px solid ${mix(bg0, tx, 0.12)}` : '1px solid transparent',
      '--scrim': dark ? 'rgba(0,0,0,.6)' : 'rgba(30,10,25,.34)'
    }
    for (const k in v) app.style.setProperty(k, v[k])
    root.style.background = bg
  }
  applyVars()
  const offTheme = ctx.onThemeChange?.(() => applyVars())
  if (typeof offTheme === 'function') cleanups.push(offTheme)

  // compact card (a small home-screen tile): the hero is the widget
  let lastW = 0
  const ro = new ResizeObserver(() => {
    app.classList.toggle('compact', root.clientHeight > 0 && root.clientHeight < 520)
    if (root.clientWidth !== lastW) { lastW = root.clientWidth; paintSeg(); if (!anim.scr) paintPw(heroText()) }
  })
  ro.observe(root)
  cleanups.push(() => ro.disconnect())

  // ───────────────────────── animation (one rAF loop) ─────────────────────────
  let raf = 0, paused = !!ctx.paused
  const anim = { scr: null, bitsFrom: 0, bitsTo: 0, bitsT0: 0, bitsShown: 0 }
  const SCR_MS = 520, BITS_MS = 600
  function kick() { if (!raf && !paused) raf = requestAnimationFrame(loop) }
  function loop(now) {
    raf = 0
    let more = false
    if (anim.scr) {
      const t = (now - anim.scr.t0) / SCR_MS
      if (t >= 1) { anim.scr = null; paintPw(heroText()) } else { paintPw(heroText(), t); more = true }
    }
    if (anim.bitsT0) {
      const t = Math.min(1, (now - anim.bitsT0) / BITS_MS), e = 1 - Math.pow(1 - t, 3)
      anim.bitsShown = anim.bitsFrom + (anim.bitsTo - anim.bitsFrom) * e
      R.bits.textContent = nf1.format(anim.bitsShown)
      if (t >= 1) anim.bitsT0 = 0; else more = true
    }
    if (more) kick()
  }
  // Safety net: a frame that never comes (background tab, headless) still lands on the final text.
  let settleT = 0
  function settle() { clearTimeout(settleT); settleT = setTimeout(() => { anim.scr = null; anim.bitsT0 = 0; paintPw(heroText()); R.bits.textContent = nf1.format(anim.bitsTo); anim.bitsShown = anim.bitsTo }, Math.max(SCR_MS, BITS_MS) + 120) }
  cleanups.push(() => { cancelAnimationFrame(raf); clearTimeout(settleT); clearTimeout(toastT); clearTimeout(copiedT) })
  ctx.onPause?.(() => {
    paused = true; cancelAnimationFrame(raf); raf = 0
    anim.scr = null; anim.bitsT0 = 0; R.bits.textContent = nf1.format(anim.bitsTo)
    if (reveal) setReveal(false) // auto-hide everything secret when the app goes to the background
  })
  ctx.onResume?.(() => { paused = false; paintPw(heroText()) })

  // ───────────────────────── hero ─────────────────────────
  const heroText = () => (mode === 'chk' ? checkText : current.text)
  // A PIN lives behind a lockout (a phone wipes or locks after a few tries), so it is rated
  // by length against that threat rather than against an offline cracker.
  const levelFor = (m, bits, o) => (m === 'pin' ? (o.n <= 4 ? 1 : o.n <= 6 ? 2 : o.n <= 8 ? 3 : 4) : levelOf(bits))
  const compactN = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 0 })
  const clsOf = (ch) => (/[0-9]/.test(ch) ? 'd' : /[A-Za-z]/.test(ch) ? (ch === ch.toUpperCase() ? 'u' : 'l') : ch === ' ' ? 'sp' : 's')
  // Monospace glyphs are ~0.6em wide: pick the biggest size that fits the text in the fewest
  // lines (one line for a typical password), never below 17px.
  function fitSize(m, n) {
    if (m === 'pp') return n <= 28 ? 24 : n <= 44 ? 20 : 17
    const w = R.pw.clientWidth || 300, per = m === 'pin' ? 0.84 : 0.62
    for (let L = 1; L <= 4; L++) { const s = (w * L) / (Math.max(n, 1) * per) - 0.5; if (s >= 18) return Math.floor(Math.min(L === 1 ? 34 : 22, s)) }
    return 17
  }
  function paintPw(text, t = 1) {
    const m = mode === 'chk' ? 'chk' : current.mode
    const chars = [...text]
    if (m === 'chk' && !chars.length) { R.pw.className = 'pw empty'; R.pw.textContent = 'Type a password below'; return }
    const size = fitSize(m, chars.length)
    R.pw.className = 'pw ' + (m === 'pin' ? 'is-pin' : m === 'pp' ? 'is-pp' : '') + (reveal ? '' : ' masked')
    R.pw.style.fontSize = size + 'px'
    if (!reveal) { R.pw.style.fontSize = '22px'; R.pw.innerHTML = `<span class="dots">${'•'.repeat(Math.min(chars.length, 18))}</span>`; return }
    const pool = m === 'pin' ? SETS.dg : m === 'pp' ? SETS.lo : classesOf(opts.pw).join('') || SETS.lo
    let h = ''
    chars.forEach((ch, i) => {
      const at = chars.length > 1 ? i / (chars.length - 1) : 0
      const shown = t >= 1 || t > at * 0.72 + 0.22 || (m === 'pp' && !/[a-z]/i.test(ch))
      const c = shown ? ch : pick(pool)
      h += c === ' ' ? '<span class="sp"> </span><wbr>' : `<span class="${clsOf(c)}${shown ? '' : ' scr'}">${esc(c)}</span>${m === 'pp' && (!/[A-Za-z0-9]/.test(ch) || (/\d/.test(ch) && /[A-Za-z]/.test(chars[i + 1] || ''))) ? '<wbr>' : ''}`
    })
    R.pw.innerHTML = h
  }
  function summary(m, o) {
    if (m === 'pw') {
      const k = [o.up && 'A–Z', o.lo && 'a–z', o.dg && '0–9', o.sy && '#$&'].filter(Boolean).join(' · ')
      return `${o.len} characters · ${k}`
    }
    if (m === 'pp') return `${o.n} words · ${SEPS.find((s) => s.v === o.sep).label.toLowerCase()}${o.num ? ' · number' : ''}`
    return `${o.n}-digit PIN`
  }
  function paintHero() {
    const chk = mode === 'chk'
    app.classList.toggle('m-chk', chk)
    R.tag.innerHTML = chk ? `${ic(I.search)}<span>Strength check · estimate</span>` : `${ic(MODE_ICON[current.mode])}<span>${esc(summary(current.mode, opts[current.mode]))}</span>`
    const eye = app.querySelector('[data-act=reveal]')
    eye.innerHTML = ic(reveal ? I.eye : I.eyeOff)
    eye.setAttribute('aria-pressed', String(!reveal))
    paintPw(chk ? checkText : current.text)
    const bits = chk ? (checkRes ? checkRes.bits : 0) : current.bits
    const has = !chk || !!checkRes
    const pinMode = !chk && current.mode === 'pin'
    const lv = chk ? levelOf(bits) : levelFor(current.mode, bits, opts.pin)
    ;[...R.meter.children].forEach((el, i) => { el.style.background = has && i <= lv ? LEVELS[lv].c : ''; el.classList.toggle('on', has && i <= lv) })
    R.lvl.textContent = has ? LEVELS[lv].name : '—'
    R.lvl.style.color = has ? LEVELS[lv].c : ''
    R.crack.textContent = !has ? '—' : pinMode ? `1 in ${compactN.format(Math.pow(10, opts.pin.n))}` : crackText(bits, OFFLINE)
    R.crackL.textContent = pinMode ? 'Odds per guess' : 'Offline crack'
    tweenBits(has ? bits : 0)
  }
  function tweenBits(to) {
    anim.bitsFrom = anim.bitsShown; anim.bitsTo = to
    if (reduced || paused || Math.abs(to - anim.bitsShown) < 0.5) { anim.bitsShown = to; anim.bitsT0 = 0; R.bits.textContent = nf1.format(to); return }
    anim.bitsT0 = performance.now(); kick(); settle()
  }
  function generate(animate = true, record = true) {
    const m = mode === 'chk' ? current.mode : mode
    const o = opts[m]
    const [gen, bitsOf] = GEN[m]
    current = { mode: m, text: gen(o), bits: bitsOf(o) }
    if (animate && !reduced && !paused && reveal) { anim.scr = { t0: performance.now() }; kick(); settle() }
    paintHero()
    if (anim.scr) paintPw(heroText(), 0)
    if (record) pushSession()
  }
  let sessionT = 0
  function pushSession() {
    // Slider drags generate many; only the one you stop on lands in the list.
    clearTimeout(sessionT)
    const snap = { ...current, lv: levelFor(current.mode, current.bits, opts.pin), at: Date.now() }
    sessionT = setTimeout(() => {
      if (session[0]?.text === snap.text) return
      session.unshift(snap); session.length = Math.min(session.length, 12)
      paintSession()
    }, 450)
  }
  cleanups.push(() => clearTimeout(sessionT))

  // ───────────────────────── segmented control ─────────────────────────
  function paintSeg() {
    const btns = [...R.seg.querySelectorAll('[data-mode]')]
    btns.forEach((b) => { const on = b.dataset.mode === mode; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)) })
    const b = btns[MODES.findIndex((m) => m.k === mode)]
    if (b && b.offsetWidth) { R.seg.style.setProperty('--x', b.offsetLeft + 'px'); R.seg.style.setProperty('--w', b.offsetWidth + 'px') }
  }

  // ───────────────────────── options ─────────────────────────
  const sw = (key, label, sub, on) => `<button class="sw-row" data-sw="${key}" role="switch" aria-checked="${on}"><span class="sw-tx"><b>${label}</b>${sub ? `<small>${sub}</small>` : ''}</span><span class="sw ${on ? 'on' : ''}"><i></i></span></button>`
  const stepper = (val, unit, min, max, key) => `
    <div class="len-row">
      <div class="len-num"><b data-r="lenNum">${val}</b><span>${unit}</span></div>
      <div class="steps"><button class="ib step" data-step="-1" aria-label="Fewer" ${val <= min ? 'disabled' : ''}>${ic(I.minus)}</button><button class="ib step" data-step="1" aria-label="More" ${val >= max ? 'disabled' : ''}>${ic(I.plus)}</button></div>
    </div>
    <input type="range" class="range" data-range="${key}" min="${min}" max="${max}" value="${val}" aria-label="${unit}" style="--p:${((val - min) / (max - min)) * 100}%">`
  function paintOpts() {
    const m = mode
    let h = ''
    if (m === 'pw') {
      const o = opts.pw
      h = `${stepper(o.len, 'characters', ...LIM.pw, 'len')}
        <div class="keys">${[['up', 'ABC', 'Upper'], ['lo', 'abc', 'Lower'], ['dg', '123', 'Digits'], ['sy', '#$&', 'Symbols']].map(([k, cap, lab]) => `<button class="key ${o[k] ? 'on' : ''}" data-key="${k}" aria-pressed="${o[k]}"><b>${cap}</b><span>${lab}</span></button>`).join('')}</div>
        ${sw('amb', 'Avoid look-alikes', 'Leaves out I l 1 O 0 o', o.amb)}`
    } else if (m === 'pp') {
      const o = opts.pp
      h = `${stepper(o.n, o.n === 1 ? 'word' : 'words', ...LIM.pp, 'n')}
        <div class="lbl">Separator</div>
        <div class="keys k5">${SEPS.map((s) => `<button class="key ${o.sep === s.v ? 'on' : ''}" data-sep="${esc(s.v)}" aria-pressed="${o.sep === s.v}" aria-label="${s.label}"><b>${esc(s.k)}</b><span>${s.label === 'Random digits' ? 'Digits' : s.label === 'Underscore' ? 'Under' : s.label}</span></button>`).join('')}</div>
        ${sw('cap', 'Capitalize words', 'Correct-Horse-Battery', o.cap)}
        ${sw('num', 'Add a number', 'One random digit on one word', o.num)}`
    } else if (m === 'pin') {
      const o = opts.pin
      h = `<div class="lbl">Length</div>
        <div class="keys k5">${[4, 6, 8, 10, 12].map((n) => `<button class="key ${o.n === n ? 'on' : ''}" data-pin="${n}" aria-pressed="${o.n === n}"><b>${n}</b><span>digits</span></button>`).join('')}</div>
        ${sw('pat', 'Avoid obvious patterns', 'No 1234, 1111, 1212, years or top PINs', o.pat)}`
    } else {
      h = `<label class="field"><span class="sr">Password to check</span><input data-r="chkIn" type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Type or paste a password" value="${esc(checkText)}"><button class="ib" data-act="chkEye" aria-label="Show or hide">${ic(reveal ? I.eye : I.eyeOff)}</button></label>
        <p class="note">${ic(I.shield)}Checked right here on your device. Nothing you type is saved or sent.</p>
        <div data-r="tips"></div>`
    }
    R.opts.innerHTML = h
    R.opts.dataset.m = m
    if (m === 'chk') {
      const inp = R.opts.querySelector('[data-r=chkIn]')
      inp.type = reveal ? 'text' : 'password'
      inp.addEventListener('input', () => { checkText = inp.value; runCheck() })
      paintTips()
    }
  }
  function runCheck() {
    checkRes = checkText ? analyze(checkText) : null
    paintHero(); paintTips()
  }
  const SAMPLES = ['password123', 'Tr0ub4dor&3', 'Summer2024!', 'correct horse battery staple']
  function paintTips() {
    const box = R.opts.querySelector('[data-r=tips]')
    if (!box) return
    if (!checkRes) {
      box.innerHTML = `<div class="lbl">Try an example</div><div class="chips">${SAMPLES.map((s) => `<button class="chip" data-sample="${esc(s)}">${esc(s)}</button>`).join('')}</div>`
      return
    }
    const on = (r) => crackText(checkRes.bits, r)
    box.innerHTML = `<ul class="tips">${checkRes.tips.map((t, i) => `<li class="${t.bad ? 'bad' : 'good'}" style="--d:${i * 40}ms">${ic(t.bad ? I.alert : I.check)}<span>${esc(t.t)}</span></li>`).join('')}</ul>
      <div class="pieces" aria-label="How a cracker would split it">${checkRes.pieces.reduce((a, p) => { const last = a[a.length - 1]; if (p.t === 'char' && last && last.t === 'char') last.w += p.w; else a.push({ t: p.t, w: p.w }); return a }, []).map((p) => `<span class="pc pc-${p.t}"><b>${esc(reveal ? p.w : '•'.repeat(Math.min([...p.w].length, 12)))}</b><small>${{ char: 'random', common: 'common', word: 'word', year: 'year', repeat: 'repeat', seq: 'sequence' }[p.t]}</small></span>`).join('')}</div>
      <div class="kv"><span>Online, unthrottled (10/s)</span><b>${on(ONLINE)}</b></div>
      <div class="kv"><span>Offline, fast hash (100B/s)</span><b>${on(OFFLINE)}</b></div>
      ${checkRes.bits < 60 ? `<button class="wide" data-act="useGen">${ic(I.dice)}Generate a strong one instead</button>` : ''}`
  }

  // ───────────────────────── recipes ─────────────────────────
  const EXAMPLES = [
    { id: 'ex1', name: 'Bank & email', mode: 'pw', opts: { len: 24, up: true, lo: true, dg: true, sy: true, amb: false } },
    { id: 'ex2', name: 'Wi-Fi for guests', mode: 'pp', opts: { n: 4, sep: ' ', cap: false, num: true } },
    { id: 'ex3', name: 'Phone unlock', mode: 'pin', opts: { n: 6, pat: true } }
  ]
  function paintRecipes() {
    const showEx = !hideEx && recState === 'ready' && !recipes.length
    let body = ''
    if (recState === 'loading') body = '<div class="sk"></div><div class="sk"></div>'
    else if (recState === 'error') body = `<div class="err"><p>Couldn’t load your recipes.</p><button class="pill" data-act="retry">Retry</button></div>`
    else {
      const list = showEx ? EXAMPLES : recipes
      body = list.map((r, i) => `<div class="rc" style="--d:${i * 45}ms">
          <button class="rc-main" data-recipe="${esc(r.id)}"><span class="rc-ic m-${r.mode}">${ic(MODE_ICON[r.mode])}</span><span class="rc-tx"><b>${esc(r.name)}${showEx ? '<em>Example</em>' : ''}</b><small>${esc(summary(r.mode, norm(r.mode, r.opts)))}</small></span></button>
          ${showEx ? '' : `<button class="ib rc-x" data-del="${esc(r.id)}" aria-label="Delete ${esc(r.name)}">${ic(I.x)}</button>`}
        </div>`).join('')
      if (!list.length) body = `<p class="empty">Save settings you use often — say, 16 characters without symbols for an old router — and get them back in one tap.</p>`
    }
    R.recipes.innerHTML = `<div class="ch"><h2>Recipes</h2>${showEx ? '<button class="lnk" data-act="hideEx">Hide examples</button>' : ''}</div>
      ${body}
      ${mode === 'chk' ? '' : `<button class="wide ghost" data-act="saveRecipe" ${recState !== 'ready' ? 'disabled' : ''}>${ic(I.bookmark)}Save current settings</button>`}`
  }
  async function loadRecipes() {
    recState = 'loading'; paintRecipes()
    try {
      const rows = await ctx.store.list()
      recipes = (rows || []).filter((r) => String(r.key).startsWith('recipe:') && r.value && GEN[r.value.mode])
        .map((r) => ({ ...r.value, id: r.value.id || String(r.key).slice(7) }))
        .sort((a, b) => (b.at || 0) - (a.at || 0))
      recState = 'ready'
    } catch { recState = 'error' }
    paintRecipes()
  }
  function applyRecipe(r) {
    opts[r.mode] = norm(r.mode, r.opts)
    mode = r.mode
    persist(); paintSeg(); paintOpts(); paintRecipes(); generate(true)
    toast(`Using “${r.name}”`)
    R.scroll.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
  }
  async function saveRecipe(name) {
    const m = mode === 'chk' ? current.mode : mode
    const id = Date.now().toString(36) + randInt(1e6).toString(36)
    const r = { id, name: name.slice(0, 40), mode: m, opts: { ...opts[m] }, at: Date.now() }
    recipes.unshift(r); paintRecipes()
    try { await ctx.store.put('recipe:' + id, r); toast('Recipe saved') } catch {
      recipes = recipes.filter((x) => x.id !== id); paintRecipes(); toast('Couldn’t save — try again')
    }
  }
  async function deleteRecipe(id) {
    const r = recipes.find((x) => x.id === id)
    if (!r) return
    recipes = recipes.filter((x) => x.id !== id); paintRecipes()
    try { await ctx.store.delete('recipe:' + id) } catch { recipes.unshift(r); paintRecipes(); toast('Couldn’t delete — try again'); return }
    undo = async () => { recipes.unshift(r); recipes.sort((a, b) => (b.at || 0) - (a.at || 0)); paintRecipes(); try { await ctx.store.put('recipe:' + id, r) } catch { toast('Couldn’t restore') } }
    toast(`Deleted “${r.name}”`, true)
  }

  // ───────────────────────── session list ─────────────────────────
  const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 45 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago` }
  const peek = (s) => { const c = [...s]; return c.length <= 6 ? '•'.repeat(c.length) : c.slice(0, 3).join('') + '•'.repeat(Math.min(10, c.length - 5)) + c.slice(-2).join('') }
  function paintSession() {
    const body = session.length
      ? `<ul class="hist">${session.map((s, i) => `<li><button class="h-row" data-hist="${i}"><span class="h-dot" style="background:${LEVELS[s.lv].c}"></span><span class="h-pw">${esc(reveal ? s.text : peek(s.text))}</span><span class="h-meta">${ago(s.at)}</span>${ic(I.copy, 'h-c')}</button></li>`).join('')}</ul>`
      : '<p class="empty">Passwords you generate show up here so you can grab an earlier one. Tap one to copy.</p>'
    R.session.innerHTML = `<div class="ch"><h2>This session</h2>${session.length ? '<button class="lnk" data-act="clearHist">Clear</button>' : ''}</div>
      <p class="sub">Kept in memory only — gone when you close the app.</p>${body}`
  }

  // ───────────────────────── copy / toast / sheet ─────────────────────────
  let toastT = 0, copiedT = 0
  function toast(msg, withUndo = false) {
    R.toast.innerHTML = `<span>${esc(msg)}</span>${withUndo ? '<button data-act="undo">Undo</button>' : ''}`
    R.toast.classList.add('on')
    clearTimeout(toastT)
    toastT = setTimeout(() => { R.toast.classList.remove('on'); undo = null }, withUndo ? 4500 : 1800)
  }
  async function copyText(text) {
    try {
      if (navigator.clipboard?.writeText) {
        await Promise.race([navigator.clipboard.writeText(text), new Promise((_, rj) => setTimeout(() => rj(new Error('timeout')), 1200))])
        return true
      }
    } catch {}
    try {
      const box = R.copybox
      box.value = text; box.focus({ preventScroll: true }); box.select(); box.setSelectionRange(0, text.length)
      const ok = document.execCommand('copy'); box.blur()
      return !!ok
    } catch { return false }
  }
  async function copyCurrent(text = current.text) {
    if (!text) return
    const ok = await copyText(text)
    try { navigator.vibrate?.(8) } catch {}
    if (ok) {
      const b = app.querySelector('[data-act=copy]')
      b.classList.add('done'); b.querySelector('span').textContent = 'Copied'
      clearTimeout(copiedT); copiedT = setTimeout(() => { b.classList.remove('done'); b.querySelector('span').textContent = 'Copy' }, 1400)
      toast('Copied to clipboard')
    } else {
      if (!reveal) setReveal(true)
      const sel = getSelection(); const rg = document.createRange(); rg.selectNodeContents(R.pw); sel.removeAllRanges(); sel.addRange(rg)
      toast('Copy blocked here — long-press the password to copy')
    }
  }
  let sheetOpen = false
  function openSheet(html, onOpen) {
    R.sheetBody.innerHTML = html
    sheetOpen = true
    app.classList.add('sheet-on')
    R.sheet.style.transform = ''
    onOpen?.()
  }
  function closeSheet() { sheetOpen = false; app.classList.remove('sheet-on'); R.sheet.style.transform = '' }
  function openSave() {
    const m = mode === 'chk' ? current.mode : mode
    openSheet(`<h3>Save as recipe</h3>
      <p class="sub">${ic(MODE_ICON[m])}${esc(summary(m, opts[m]))}</p>
      <label class="field solo"><span class="sr">Recipe name</span><input data-r="rname" maxlength="40" enterkeyhint="done" placeholder="e.g. Work laptop" autocomplete="off"></label>
      <p class="note">${ic(I.shield)}Only these settings are saved, never a password.</p>
      <div class="sheet-acts"><button class="pill ghost" data-act="close">Cancel</button><button class="pill solid" data-act="doSave">Save recipe</button></div>`,
    () => { const i = R.sheetBody.querySelector('[data-r=rname]'); i.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); app.querySelector('[data-act=doSave]').click() } }); setTimeout(() => { try { i.focus({ preventScroll: true }) } catch {} }, 260) })
  }
  function openInfo() {
    const ex = [[40, 'Fair'], [60, 'Strong'], [80, 'Very strong'], [128, 'Very strong']]
    openSheet(`<h3>How strength is measured</h3>
      <p class="sub">Entropy is how many yes/no guesses it takes to cover every possible result. Each extra bit doubles the work.</p>
      <div class="lv">${LEVELS.map((l, i) => `<div><i style="background:${l.c}"></i><b>${l.name}</b><span>${['under 28 bits', '28–39 bits', '40–59 bits', '60–79 bits', '80 bits and up'][i]}</span></div>`).join('')}</div>
      <p class="sub">“Offline crack” is the average time for a GPU rig making 100 billion guesses a second against a fast, unsalted hash — close to the worst case after a data breach. A well-run site with slow hashing and rate limits is far harder to attack.</p>
      <div class="kv"><span>Each passphrase word (2,048-word list)</span><b>11 bits</b></div>
      <div class="kv"><span>Each random character (all 4 types)</span><b>≈ 6.3 bits</b></div>
      <div class="kv"><span>Each PIN digit</span><b>≈ 3.3 bits</b></div>
      ${ex.map(([b]) => `<div class="kv"><span>${b} bits offline</span><b>${crackText(b, OFFLINE)}</b></div>`).join('')}
      <p class="sub">The Check tab estimates a password you type by spotting what crackers try first — common passwords, words, swaps like @ for a, sequences, repeats and years. It is an estimate, not a guarantee.</p>
      <div class="sheet-acts"><button class="pill solid" data-act="close">Got it</button></div>`)
  }
  // swipe down to dismiss
  ;(() => {
    let y0 = null, dy = 0
    R.sheet.addEventListener('touchstart', (e) => { if (R.sheetBody.scrollTop > 0 && !e.target.closest('.grab')) return; y0 = e.touches[0].clientY; dy = 0; R.sheet.style.transition = 'none' }, { passive: true })
    R.sheet.addEventListener('touchmove', (e) => { if (y0 == null) return; dy = Math.max(0, e.touches[0].clientY - y0); R.sheet.style.transform = `translateY(${dy}px)` }, { passive: true })
    R.sheet.addEventListener('touchend', () => { if (y0 == null) return; R.sheet.style.transition = ''; y0 = null; if (dy > 90) closeSheet(); else R.sheet.style.transform = '' })
  })()

  // ───────────────────────── events ─────────────────────────
  function setReveal(v) {
    reveal = v
    paintHero(); paintSession()
    const i = R.opts.querySelector('[data-r=chkIn]'); if (i) i.type = reveal ? 'text' : 'password'
    const ce = R.opts.querySelector('[data-act=chkEye]'); if (ce) ce.innerHTML = ic(reveal ? I.eye : I.eyeOff)
    if (mode === 'chk') paintTips()
  }
  function setMode(m) {
    if (m === mode) return
    mode = m; persist(); paintSeg(); paintOpts(); paintRecipes()
    if (m === 'chk') paintHero(); else if (current.mode !== m || !current.text) generate(true); else paintHero()
  }
  function changeOpt(patch, animate = true) {
    const m = mode
    opts[m] = norm(m, { ...opts[m], ...patch })
    persist(); generate(animate)
  }
  function syncStepper() {
    const m = mode, o = opts[m], key = m === 'pw' ? 'len' : 'n', v = o[key], [min, max] = LIM[m]
    const num = R.opts.querySelector('[data-r=lenNum]'); if (num) num.textContent = v
    const rg = R.opts.querySelector('.range'); if (rg) { rg.value = v; rg.style.setProperty('--p', ((v - min) / (max - min)) * 100 + '%') }
    const unit = R.opts.querySelector('.len-num span'); if (unit && m === 'pp') unit.textContent = v === 1 ? 'word' : 'words'
    R.opts.querySelectorAll('[data-step]').forEach((b) => { b.disabled = b.dataset.step === '-1' ? v <= min : v >= max })
  }
  app.addEventListener('input', (e) => {
    const rg = e.target.closest('.range')
    if (!rg) return
    const key = rg.dataset.range
    opts[mode] = norm(mode, { ...opts[mode], [key]: +rg.value })
    syncStepper(); persist(); generate(false)
  })
  app.addEventListener('change', (e) => { if (e.target.closest('.range')) generate(true, false) })
  app.addEventListener('click', (e) => {
    const t = e.target.closest('button')
    if (!t || t.disabled) return
    const d = t.dataset
    if (d.mode) return setMode(d.mode)
    if (d.step) {
      const key = mode === 'pw' ? 'len' : 'n'
      changeOpt({ [key]: opts[mode][key] + Number(d.step) }); syncStepper(); return
    }
    if (d.key) {
      const o = opts.pw
      const onCount = ['up', 'lo', 'dg', 'sy'].filter((k) => o[k]).length
      if (o[d.key] && onCount === 1) { t.classList.remove('nope'); void t.offsetWidth; t.classList.add('nope'); toast('Keep at least one kind of character'); return }
      changeOpt({ [d.key]: !o[d.key] })
      t.classList.toggle('on', opts.pw[d.key]); t.setAttribute('aria-pressed', String(opts.pw[d.key])); return
    }
    if (d.sep != null) { changeOpt({ sep: d.sep }); paintOpts(); return }
    if (d.pin) { changeOpt({ n: Number(d.pin) }); paintOpts(); return }
    if (d.sw) {
      changeOpt({ [d.sw]: !opts[mode][d.sw] })
      const on = opts[mode][d.sw]
      t.setAttribute('aria-checked', String(on)); t.querySelector('.sw').classList.toggle('on', on); return
    }
    if (d.sample) { checkText = d.sample; const i = R.opts.querySelector('[data-r=chkIn]'); if (i) i.value = checkText; runCheck(); return }
    if (d.recipe) { const r = [...EXAMPLES, ...recipes].find((x) => x.id === d.recipe); if (r) applyRecipe(r); return }
    if (d.del) return deleteRecipe(d.del)
    if (d.hist != null) { const s = session[+d.hist]; if (s) copyCurrent(s.text); return }
    switch (d.act) {
      case 'regen': t.classList.remove('spin'); void t.offsetWidth; t.classList.add('spin'); generate(true); break
      case 'copy': copyCurrent(); break
      case 'reveal': case 'chkEye': setReveal(!reveal); break
      case 'info': openInfo(); break
      case 'close': closeSheet(); break
      case 'saveRecipe': openSave(); break
      case 'doSave': {
        const i = R.sheetBody.querySelector('[data-r=rname]')
        const m = mode === 'chk' ? current.mode : mode
        const name = (i?.value || '').trim() || summary(m, opts[m])
        closeSheet(); saveRecipe(name); break
      }
      case 'hideEx': hideEx = true; persist(); paintRecipes(); break
      case 'retry': loadRecipes(); break
      case 'clearHist': session.length = 0; paintSession(); break
      case 'undo': { const u = undo; undo = null; R.toast.classList.remove('on'); u?.(); break }
      case 'useGen': setMode('pw'); R.scroll.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); break
    }
  })
  R.scrim.addEventListener('click', closeSheet)
  const onKey = (e) => { if (e.key === 'Escape' && sheetOpen) closeSheet() }
  document.addEventListener('keydown', onKey)
  cleanups.push(() => document.removeEventListener('keydown', onKey))

  // ───────────────────────── boot ─────────────────────────
  paintSeg()
  paintOpts()
  paintRecipes()
  paintSession()
  if (mode === 'chk') { current = { mode: 'pw', text: GEN.pw[0](opts.pw), bits: GEN.pw[1](opts.pw) }; paintHero() } else generate(!paused)
  await loadRecipes()

  // ───────────────────────── styles ─────────────────────────
  function CSS() {
    const P = '#pg-app'
    return `
#root.pg{overflow:hidden!important;overflow:clip!important;padding:0!important;padding-bottom:0!important}
#root.pg>#pg-app{overflow:hidden!important;overflow:clip!important;min-height:0}
${P}{position:relative;display:flex;flex-direction:column;height:100%;width:100%;min-width:0!important;overflow:hidden!important;overflow:clip!important;background:var(--bg);color:var(--tx);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
${P} *{box-sizing:border-box}
${P} button{font:inherit;color:inherit;background:none;border:0;padding:0;margin:0;cursor:pointer;min-width:0;overflow-wrap:normal;touch-action:manipulation}
${P} button:disabled{opacity:.35;cursor:default}
${P} label,${P} p,${P} h1,${P} h2,${P} h3,${P} li{overflow-wrap:normal}
${P} .ic{width:20px;height:20px;flex:none;display:block}
${P} .scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 16px max(24px,env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:14px}
${P} .scroll>*{flex:none}
${P} .top{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:max(0px,env(safe-area-inset-top))}
${P} .brand{display:flex;align-items:center;gap:11px;min-width:0}
${P} .logo{width:38px;height:38px;border-radius:12px;display:grid;place-items:center;background:linear-gradient(140deg,var(--ac),#9333ea);color:#fff;box-shadow:0 4px 14px color-mix(in srgb,var(--ac) 35%,transparent)}
${P} .logo .ic{width:19px;height:19px}
${P} h1{margin:0;font-size:21px;font-weight:750;letter-spacing:-.02em;line-height:1.1}
${P} .brand p{margin:2px 0 0;font-size:12.5px;color:var(--mu)}
${P} .ib{width:44px;height:44px;min-height:44px!important;min-width:44px!important;border-radius:14px;display:grid;place-items:center;color:var(--mu);font-size:15px!important}
${P} .ib:active{transform:scale(.92)}
/* hero: the ink slab */
${P} .hero{position:relative;border-radius:24px;padding:14px 16px 16px;background:var(--ink);color:#f6f1fb;border:1px solid var(--ink-edge);overflow:hidden;isolation:isolate;
  box-shadow:0 2px 4px rgba(26,20,36,.12),0 16px 36px rgba(60,20,70,.22)}
${P} .hero::before{content:"";position:absolute;inset:0;z-index:-1;background:
  radial-gradient(120% 90% at 100% 0%,color-mix(in srgb,#db2777 34%,transparent),transparent 55%),
  radial-gradient(90% 80% at 0% 100%,color-mix(in srgb,#7c3aed 26%,transparent),transparent 60%),
  radial-gradient(circle at 1px 1px,rgba(255,255,255,.07) 1px,transparent 1.2px) 0 0/14px 14px}
${P} .hero-top{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:-6px -8px 4px 0}
${P} .tag{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;color:rgba(246,241,251,.72);min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${P} .tag .ic{width:15px;height:15px;color:#f9a8d4}
${P} .tag span{overflow:hidden;text-overflow:ellipsis}
${P} .hero .eye{color:rgba(246,241,251,.75)}
${P} .pw{font-family:"SF Mono",ui-monospace,Menlo,"Roboto Mono",monospace;font-weight:600;line-height:1.28;letter-spacing:.01em;min-height:1.3em;word-break:break-all;overflow-wrap:anywhere;margin:2px 0 14px;user-select:text;-webkit-user-select:text;transition:font-size .2s}
${P} .pw.is-pp{word-break:normal;overflow-wrap:anywhere}
${P} .pw.is-pin{letter-spacing:.22em}
${P} .pw .u,${P} .pw .l{color:#fbf7ff}
${P} .pw .d{color:#67e8f9}
${P} .pw .s{color:#fcd34d}
${P} .pw .scr{opacity:.55;color:#f9a8d4}
${P} .pw.masked .dots{color:rgba(246,241,251,.55);letter-spacing:.08em}
${P} .pw.empty{font-family:inherit;font-weight:600;font-size:20px!important;color:rgba(246,241,251,.45)}
${P} .meter{display:grid;grid-template-columns:repeat(5,1fr);gap:5px;margin-bottom:12px}
${P} .meter i{height:6px;border-radius:3px;background:rgba(255,255,255,.12);transition:background .35s,transform .35s}
${P} .meter i.on{transform:scaleY(1.15)}
${P} .stats{display:grid;grid-template-columns:minmax(94px,auto) minmax(64px,auto) minmax(0,1fr);gap:14px;margin-bottom:14px;align-items:start}
${P} .stat{min-width:0}
${P} .stat b{display:block;font-size:16px;font-weight:700;letter-spacing:-.01em;white-space:nowrap;line-height:1.2}
${P} .stat:last-child b{white-space:normal}
${P} .stat b small{font-size:12px;font-weight:600;opacity:.6}
${P} .stat>span{display:block;font-size:11.5px;color:rgba(246,241,251,.55);margin-top:2px;white-space:nowrap}
${P} .acts{display:flex;gap:10px}
${P} .regen{width:52px;height:52px;min-height:52px!important;border-radius:16px;display:grid;place-items:center;background:rgba(255,255,255,.1);color:#fff;border:1px solid rgba(255,255,255,.12)}
${P} .regen .ic{width:24px;height:24px}
${P} .regen.spin .ic{animation:pg-spin .5s cubic-bezier(.3,1.4,.5,1)}
${P} .copy{flex:1;height:52px;min-height:52px!important;border-radius:16px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:16.5px!important;font-weight:700;background:linear-gradient(135deg,#ec4899,#db2777 55%,#be185d);color:#fff;box-shadow:0 6px 18px rgba(219,39,119,.38);position:relative}
${P} .copy .c2{display:none}
${P} .copy.done .c1{display:none}
${P} .copy.done .c2{display:block;animation:pg-pop .35s cubic-bezier(.3,1.6,.5,1)}
${P} .copy.done{background:linear-gradient(135deg,#22c55e,#16a34a)}
${P} .regen:active,${P} .copy:active{transform:scale(.96)}
${P}.m-chk .acts{display:none}
${P}.m-chk .stats{margin-bottom:2px}
/* segmented */
${P} .seg{position:relative;display:grid;grid-template-columns:repeat(4,auto);padding:4px;border-radius:16px;background:var(--sf2);border:var(--border)}
${P} .seg button{position:relative;z-index:1;height:40px;min-height:40px!important;font-size:clamp(13px,3.6vw,14.5px)!important;letter-spacing:-.01em;font-weight:650;color:var(--mu);white-space:nowrap;border-radius:12px;transition:color .2s}
${P} .seg button.on{color:var(--tx)}
${P} .seg-ink{position:absolute;top:4px;bottom:4px;left:0;width:var(--w,calc((100% - 8px)/4));border-radius:12px;background:var(--seg-ink);box-shadow:0 1px 3px rgba(0,0,0,.12);transform:translateX(var(--x,4px));transition:transform .32s cubic-bezier(.3,1.2,.5,1),width .32s cubic-bezier(.3,1.2,.5,1)}
/* cards */
${P} .card{background:var(--sf);border-radius:22px;padding:16px;box-shadow:var(--shadow);border:var(--border)}
${P} .ch{display:flex;align-items:center;justify-content:space-between;min-height:28px}
${P} h2{margin:0;font-size:17px;font-weight:720;letter-spacing:-.01em}
${P} .lnk{font-size:14px!important;font-weight:600;color:var(--ac);min-height:36px!important;padding:0 2px}
${P} .sub{margin:4px 0 10px;font-size:13px;color:var(--mu);line-height:1.4;display:flex;gap:6px;align-items:flex-start}
${P} .sub .ic{width:16px;height:16px;margin-top:1px}
${P} .lbl{font-size:12.5px;font-weight:650;color:var(--mu);text-transform:uppercase;letter-spacing:.06em;margin:14px 0 8px}
${P} .opts>.lbl:first-child{margin-top:0}
${P} .len-row{display:flex;align-items:center;justify-content:space-between}
${P} .len-num b{font-size:40px;font-weight:780;letter-spacing:-.03em;line-height:1}
${P} .len-num span{margin-left:8px;font-size:15px;color:var(--mu);font-weight:600}
${P} .steps{display:flex;gap:8px}
${P} .step{background:var(--sf2);color:var(--tx);border-radius:14px}
${P} .range{-webkit-appearance:none;appearance:none;width:100%;height:36px;min-height:36px!important;margin:6px 0 4px;background:transparent;touch-action:pan-y;font-size:16px}
${P} .range::-webkit-slider-runnable-track{height:8px;border-radius:4px;background:linear-gradient(90deg,var(--ac) var(--p),var(--sf2) var(--p))}
${P} .range::-webkit-slider-thumb{-webkit-appearance:none;width:28px;height:28px;border-radius:50%;margin-top:-10px;background:#fff;border:0;box-shadow:0 1px 3px rgba(0,0,0,.25),0 0 0 4px color-mix(in srgb,var(--ac) 22%,transparent)}
${P} .range::-moz-range-track{height:8px;border-radius:4px;background:var(--sf2)}
${P} .range::-moz-range-progress{height:8px;border-radius:4px;background:var(--ac)}
${P} .range::-moz-range-thumb{width:28px;height:28px;border-radius:50%;background:#fff;border:0;box-shadow:0 1px 3px rgba(0,0,0,.25)}
/* keycaps */
${P} .keys{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:6px}
${P} .keys.k5{grid-template-columns:repeat(5,1fr);gap:7px}
${P} .key{height:62px;min-height:62px!important;border-radius:14px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;background:var(--key);
  border:1px solid var(--key-edge);box-shadow:0 3px 0 var(--key-edge);transform:translateY(0);transition:transform .12s,box-shadow .12s,background .2s,color .2s}
${P} .key b{font-family:"SF Mono",ui-monospace,Menlo,monospace;font-size:17px;font-weight:700;letter-spacing:.02em;white-space:nowrap}
${P} .key span{font-size:11.5px!important;font-weight:600;color:var(--mu);white-space:nowrap}
${P} .key.on{background:var(--ac);border-color:color-mix(in srgb,var(--ac) 70%,#000);color:var(--ac-ink);box-shadow:0 1px 0 color-mix(in srgb,var(--ac) 60%,#000),inset 0 2px 6px rgba(0,0,0,.18);transform:translateY(2px)}
${P} .key.on span{color:color-mix(in srgb,var(--ac-ink) 78%,transparent)}
${P} .key:active{transform:translateY(3px);box-shadow:0 0 0 var(--key-edge)}
${P} .key.nope{animation:pg-nope .36s}
/* switches */
${P} .sw-row{width:100%;display:flex;align-items:center;justify-content:space-between;gap:12px;text-align:left;min-height:56px!important;padding:8px 0;border-top:1px solid var(--hair);margin-top:12px}
${P} .sw-row+.sw-row{margin-top:0}
${P} .sw-tx b{display:block;font-size:15.5px;font-weight:620}
${P} .sw-tx small{display:block;font-size:12.5px;color:var(--mu);margin-top:2px}
${P} .sw{flex:none;width:51px;height:31px;border-radius:16px;background:var(--sf2);position:relative;transition:background .25s;border:1px solid var(--hair)}
${P} .sw i{position:absolute;top:2px;left:2px;width:25px;height:25px;border-radius:50%;background:#fff;box-shadow:0 2px 4px rgba(0,0,0,.2);transition:transform .25s cubic-bezier(.3,1.3,.5,1)}
${P} .sw.on{background:var(--ac);border-color:transparent}
${P} .sw.on i{transform:translateX(20px)}
/* check */
${P} .field{display:flex;align-items:center;gap:4px;border-radius:16px;background:var(--sf2);padding:0 4px 0 14px;border:1.5px solid transparent;transition:border-color .2s}
${P} .field:focus-within{border-color:var(--ac)}
${P} .field input{flex:1;min-width:0;height:52px;min-height:52px;border:0;background:transparent;color:var(--tx);font:600 17px/1 "SF Mono",ui-monospace,Menlo,monospace!important;outline:none;padding:0}
${P} .field.solo{padding-right:14px}
${P} .field.solo input{font:600 17px/1 -apple-system,BlinkMacSystemFont,system-ui,sans-serif!important}
${P} .field input::placeholder{color:var(--mu);font-weight:500;font-family:-apple-system,BlinkMacSystemFont,system-ui,sans-serif;letter-spacing:0}
${P} .note{display:flex;align-items:center;gap:7px;font-size:12.5px;color:var(--mu);margin:10px 0 0}
${P} .note .ic{width:16px;height:16px;color:#22c55e}
${P} .chips{display:flex;flex-wrap:wrap;gap:8px}
${P} .chip{min-height:38px!important;padding:0 13px;border-radius:12px;background:var(--sf2);font:600 14px/1 "SF Mono",ui-monospace,Menlo,monospace!important;white-space:nowrap}
${P} .chip:active{transform:scale(.95)}
${P} .tips{list-style:none;margin:14px 0 0;padding:0;display:flex;flex-direction:column;gap:8px}
${P} .tips li{display:flex;gap:10px;align-items:flex-start;font-size:14px;line-height:1.4;padding:10px 12px;border-radius:14px;background:color-mix(in srgb,#f97316 10%,var(--sf));animation:pg-in .4s both;animation-delay:var(--d)}
${P} .tips li .ic{width:18px;height:18px;color:#f97316;margin-top:1px}
${P} .tips li.good{background:color-mix(in srgb,#22c55e 12%,var(--sf))}
${P} .tips li.good .ic{color:#22c55e}
${P} .pieces{display:flex;flex-wrap:wrap;gap:6px;margin:14px 0 6px}
${P} .pc{display:flex;flex-direction:column;align-items:center;padding:6px 9px 5px;border-radius:10px;background:var(--sf2);min-width:0;max-width:100%}
${P} .pc b{font:600 14px/1.2 "SF Mono",ui-monospace,Menlo,monospace;word-break:break-all}
${P} .pc small{font-size:10.5px;font-weight:650;text-transform:uppercase;letter-spacing:.05em;color:var(--mu);margin-top:2px}
${P} .pc-common,${P} .pc-word,${P} .pc-year{background:color-mix(in srgb,#f97316 16%,var(--sf))}
${P} .pc-seq,${P} .pc-repeat{background:color-mix(in srgb,#eab308 18%,var(--sf))}
${P} .pc-char{background:color-mix(in srgb,#22c55e 13%,var(--sf))}
${P} .kv{display:flex;justify-content:space-between;gap:12px;font-size:14px;padding:9px 0;border-top:1px solid var(--hair)}
${P} .kv span{color:var(--mu)}
${P} .kv b{font-weight:650;white-space:nowrap}
${P} .wide{width:100%;min-height:50px!important;margin-top:12px;border-radius:15px;display:flex;align-items:center;justify-content:center;gap:8px;font-size:15.5px!important;font-weight:650;background:var(--ac);color:var(--ac-ink)}
${P} .wide.ghost{background:var(--ac-soft);color:var(--ac)}
${P} .wide:active{transform:scale(.97)}
/* recipes */
${P} .rc{display:flex;align-items:center;gap:4px;border-top:1px solid var(--hair);animation:pg-in .4s both;animation-delay:var(--d)}
${P} .ch+.rc{border-top:0;margin-top:4px}
${P} .rc-main{flex:1;min-width:0;display:flex;align-items:center;gap:12px;text-align:left;min-height:60px!important;padding:8px 0}
${P} .rc-main:active{opacity:.6}
${P} .rc-ic{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;flex:none;background:var(--ac-soft);color:var(--ac)}
${P} .rc-ic.m-pp{background:color-mix(in srgb,#7c3aed 14%,var(--sf));color:#8b5cf6}
${P} .rc-ic.m-pin{background:color-mix(in srgb,#0891b2 14%,var(--sf));color:#0ea5e9}
${P} .rc-tx{min-width:0}
${P} .rc-tx b{display:flex;align-items:center;gap:7px;font-size:15.5px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${P} .rc-tx b em{font-style:normal;font-size:10.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;padding:2px 7px;border-radius:7px;background:var(--sf2);color:var(--mu)}
${P} .rc-tx small{display:block;font-size:13px;color:var(--mu);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${P} .rc-x .ic{width:17px;height:17px}
${P} .empty{margin:8px 0 2px;font-size:14px;line-height:1.45;color:var(--mu)}
${P} .sk{height:52px;border-radius:14px;margin-top:10px;background:linear-gradient(90deg,var(--sf2) 30%,color-mix(in srgb,var(--sf2) 40%,var(--sf)) 50%,var(--sf2) 70%) 0 0/300% 100%;animation:pg-sh 1.2s linear infinite}
${P} .err{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px}
${P} .err p{margin:0;font-size:14px;color:var(--mu)}
${P} .pill{min-height:44px!important;padding:0 18px;border-radius:14px;font-size:15px!important;font-weight:650;background:var(--ac-soft);color:var(--ac);white-space:nowrap}
${P} .pill.solid{background:var(--ac);color:var(--ac-ink)}
${P} .pill.ghost{background:var(--sf2);color:var(--tx)}
${P} .pill:active{transform:scale(.96)}
/* session */
${P} .hist{list-style:none;margin:0;padding:0}
${P} .hist li+li{border-top:1px solid var(--hair)}
${P} .h-row{width:100%;display:flex;align-items:center;gap:10px;min-height:48px!important;text-align:left}
${P} .h-row:active{opacity:.55}
${P} .h-dot{width:8px;height:8px;border-radius:50%;flex:none}
${P} .h-pw{flex:1;min-width:0;font:600 14.5px/1.2 "SF Mono",ui-monospace,Menlo,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
${P} .h-meta{font-size:12.5px;color:var(--mu);white-space:nowrap}
${P} .h-c{width:17px;height:17px;color:var(--mu)}
${P} .foot{display:flex;gap:8px;align-items:flex-start;margin:0 4px;font-size:12.5px;line-height:1.45;color:var(--mu)}
${P} .foot .ic{width:16px;height:16px;margin-top:1px;color:#22c55e}
${P} .foot b{font-weight:600;font-family:"SF Mono",ui-monospace,Menlo,monospace;font-size:11.5px}
/* sheet + toast */
${P} .scrim{position:absolute;inset:0;background:var(--scrim);opacity:0;pointer-events:none;transition:opacity .25s;z-index:20}
${P} .sheet[role=dialog]{position:absolute;left:0;right:0;bottom:0;z-index:21;max-width:none!important;width:100%;max-height:86%!important;display:flex;flex-direction:column;overflow:hidden!important;background:var(--sf);border-radius:24px 24px 0 0;
  transform:translateY(105%);visibility:hidden;transition:transform .34s cubic-bezier(.2,.9,.3,1),visibility 0s .34s;box-shadow:0 -10px 40px rgba(0,0,0,.2);border-top:var(--border)}
${P}.sheet-on .scrim{opacity:1;pointer-events:auto}
${P}.sheet-on .sheet[role=dialog]{transform:translateY(0);visibility:visible;transition:transform .34s cubic-bezier(.2,.9,.3,1)}
${P} .grab{height:26px;flex:none;display:grid;place-items:center;touch-action:none}
${P} .grab::after{content:"";width:38px;height:5px;border-radius:3px;background:var(--hair)}
${P} .sheet-body{overflow-y:auto;overscroll-behavior:contain;padding:0 18px max(18px,env(safe-area-inset-bottom))}
${P} h3{margin:2px 0 4px;font-size:20px;font-weight:740;letter-spacing:-.015em}
${P} .sheet-acts{display:flex;gap:10px;margin-top:16px}
${P} .sheet-acts .pill{flex:1;min-height:50px!important}
${P} .lv{display:flex;flex-direction:column;gap:8px;margin:6px 0 12px}
${P} .lv div{display:flex;align-items:center;gap:10px;font-size:14px}
${P} .lv i{width:26px;height:6px;border-radius:3px}
${P} .lv b{font-weight:650;width:92px}
${P} .lv span{color:var(--mu)}
${P} .toast{position:absolute;left:16px;right:16px;bottom:max(18px,env(safe-area-inset-bottom));z-index:30;display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:48px;padding:6px 8px 6px 16px;border-radius:16px;
  background:#1a1424;color:#fff;font-size:14.5px;font-weight:600;box-shadow:0 10px 30px rgba(0,0,0,.28);transform:translateY(140%);opacity:0;transition:transform .3s cubic-bezier(.2,.9,.3,1.1),opacity .2s;pointer-events:none}
${P} .toast.on{transform:none;opacity:1;pointer-events:auto}
${P} .toast button{min-height:36px!important;padding:0 12px;border-radius:10px;color:#f9a8d4;font-weight:700;font-size:14.5px!important}
${P} .sr{position:absolute!important;width:1px!important;height:1px!important;min-height:0!important;padding:0!important;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);border:0;opacity:0}
/* compact card */
${P}.compact .scroll{padding-top:10px;gap:10px}
${P}.compact .top{display:none}
${P}.compact .logo{width:32px;height:32px;border-radius:10px}
${P}.compact h1{font-size:18px}
${P}.compact .hero{padding:12px 14px 14px}
${P}.compact .pw{margin-bottom:10px}
${P}.compact .meter{margin-bottom:10px}
${P}.compact .stats{margin-bottom:10px}
${P}.compact .regen,${P}.compact .copy{height:46px;min-height:46px!important}
${P}.compact .regen{width:46px}
@keyframes pg-spin{from{transform:rotate(0)}to{transform:rotate(360deg)}}
@keyframes pg-pop{from{transform:scale(.4)}to{transform:scale(1)}}
@keyframes pg-nope{0%,100%{transform:translateX(0)}25%{transform:translateX(-5px)}75%{transform:translateX(5px)}}
@keyframes pg-in{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
@keyframes pg-sh{from{background-position:100% 0}to{background-position:0 0}}
@media (prefers-reduced-motion:reduce){${P} *{animation:none!important;transition:none!important}}
`
  }
}
