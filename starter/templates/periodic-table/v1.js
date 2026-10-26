// nexow:mobile-ready
// Periodic Table — all 118 elements on one screen, offline. Scrub the table with a finger
// (a live inspector sits in the gap above the transition metals), recolor it by category,
// state of matter at any temperature, electronegativity or discovery year (with a "play
// history" replay), open a sheet per element (Bohr model, electron configuration, physical
// data, a fact), star favorites, track how many you have explored, and play "Find it".
// Data is local and static (no network). Storage: ctx.store 'fav:<Z>' (one per starred
// element), 'seen' ({ z: number[] }), 'quiz' ({ best, played, correct }).
// ctx.state: { mode, temp, year, zoom, cat }.

export async function render(ctx) {
  const root = ctx.mount
  root.className = 'ptx'
  root.innerHTML = ''

  const NUM = new Intl.NumberFormat('en-US')
  const n = (v, d = 0) => new Intl.NumberFormat('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 }).format(v)
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const svg = (inner, size = 20, sw = 2.2) => `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`
  const IC = {
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
    zoomIn: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
    zoomOut: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
    star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
    play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>',
    pause: '<path d="M7 4h3.5v16H7zM13.5 4H17v16h-3.5z" fill="currentColor" stroke="none"/>',
    left: '<path d="M15 5l-7 7 7 7"/>',
    right: '<path d="M9 5l7 7-7 7"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/><path d="M12 1.5v3M12 19.5v3M1.5 12h3M19.5 12h3"/>',
    atom: '<circle cx="12" cy="12" r="1.8" fill="currentColor"/><ellipse cx="12" cy="12" rx="10" ry="4"/><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(60 12 12)"/><ellipse cx="12" cy="12" rx="10" ry="4" transform="rotate(120 12 12)"/>'
  }

  // ── Element data (Z = line index + 1) ─────────────────────────────────────
  // symbol|name|atomic mass|category|electronegativity (Pauling)|melting K|boiling K|density|year (0 = antiquity)|fact
  // Density in g/cm³, or g/L for elements that are gases at 0 °C. Radioactive-only elements: mass of the most stable isotope.
  const RAW = `H|Hydrogen|1.008|nm|2.20|13.99|20.271|0.08988|1766|The most abundant element in the universe — about three quarters of ordinary matter by mass.
He|Helium|4.0026|ng||0.95|4.222|0.1786|1868|First spotted in the Sun's spectrum during an 1868 eclipse, before anyone found it on Earth.
Li|Lithium|6.94|am|0.98|453.65|1603|0.534|1817|The lightest metal — it floats on water and powers nearly every rechargeable battery.
Be|Beryllium|9.0122|ae|1.57|1560|2742|1.85|1798|Light and stiff: the James Webb Space Telescope's mirrors are gold-coated beryllium.
B|Boron|10.81|md|2.04|2349|4200|2.08|1808|Borosilicate glass owes its resistance to heat shock to boron.
C|Carbon|12.011|nm|2.55|3915|3915|2.267|0|The backbone of all known life. Diamond and graphite are both pure carbon. Sublimes rather than melting.
N|Nitrogen|14.007|nm|3.04|63.15|77.355|1.251|1772|Makes up about 78% of the air you breathe.
O|Oxygen|15.999|nm|3.44|54.36|90.188|1.429|1774|About 21% of air and the most abundant element in Earth's crust.
F|Fluorine|18.998|ha|3.98|53.48|85.03|1.696|1886|The most electronegative and most reactive element of all.
Ne|Neon|20.180|ng||24.56|27.104|0.9002|1898|Glows red-orange in a discharge tube — the original neon sign.
Na|Sodium|22.990|am|0.93|370.944|1156.09|0.968|1807|Soft enough to cut with a knife, and reacts violently with water.
Mg|Magnesium|24.305|ae|1.31|923|1363|1.738|1755|Burns with a blinding white flame and sits at the heart of every chlorophyll molecule.
Al|Aluminum|26.982|pt|1.61|933.47|2743|2.70|1825|The most abundant metal in Earth's crust.
Si|Silicon|28.085|md|1.90|1687|3538|2.329|1824|Second most abundant element in Earth's crust and the base of every microchip.
P|Phosphorus|30.974|nm|2.19|317.3|553.7|1.823|1669|Discovered by an alchemist boiling down urine; white phosphorus glows in the dark.
S|Sulfur|32.06|nm|2.58|388.36|717.8|2.07|0|Known since antiquity as brimstone; its compounds give rotten eggs their smell.
Cl|Chlorine|35.45|ha|3.16|171.6|239.11|3.2|1774|Used to disinfect drinking water and swimming pools.
Ar|Argon|39.95|ng||83.81|87.302|1.784|1894|About 0.93% of air — by far the most common noble gas on Earth.
K|Potassium|39.098|am|0.82|336.7|1032|0.862|1807|Essential for every nerve signal you send.
Ca|Calcium|40.078|ae|1.00|1115|1757|1.55|1808|The most abundant metal in the human body, mostly in bones and teeth.
Sc|Scandium|44.956|tm|1.36|1814|3109|2.985|1879|A pinch of it makes aluminum alloys for bike frames and baseball bats much stronger.
Ti|Titanium|47.867|tm|1.54|1941|3560|4.506|1791|As strong as many steels at about 45% less weight; used in aircraft and implants.
V|Vanadium|50.942|tm|1.63|2183|3680|6.0|1801|Named after Vanadís, a Norse goddess; it toughens steel for tools.
Cr|Chromium|51.996|tm|1.66|2180|2944|7.19|1797|Gives rubies their red and stainless steel its resistance to rust.
Mn|Manganese|54.938|tm|1.55|1519|2334|7.21|1774|Essential to steelmaking, and found in most alkaline batteries.
Fe|Iron|55.845|tm|1.83|1811|3134|7.874|0|The most common element on Earth by mass, most of it in the core.
Co|Cobalt|58.933|tm|1.88|1768|3200|8.90|1735|Behind the deep "cobalt blue" of glass and ceramics.
Ni|Nickel|58.693|tm|1.91|1728|3186|8.908|1751|Resists corrosion; the US five-cent coin is 25% nickel.
Cu|Copper|63.546|tm|1.90|1357.77|2835|8.96|0|One of the first metals humans worked, and a superb conductor of electricity.
Zn|Zinc|65.38|tm|1.65|692.68|1180|7.14|1746|Galvanizes steel against rust and is an essential nutrient.
Ga|Gallium|69.723|pt|1.81|302.91|2673|5.91|1875|Melts at about 30 °C (86 °F) — it can melt in your hand.
Ge|Germanium|72.630|md|2.01|1211.4|3106|5.323|1886|Predicted by Mendeleev as "eka-silicon" 15 years before it was found.
As|Arsenic|74.922|md|2.18|887|887|5.727|1250|An infamous poison, also used in fast semiconductors such as gallium arsenide. Sublimes.
Se|Selenium|78.971|nm|2.55|494|958|4.81|1817|Named after the Moon (Greek selene); conducts better in light than in the dark.
Br|Bromine|79.904|ha|2.96|265.8|332.0|3.1028|1826|One of only two elements that are liquid at room temperature.
Kr|Krypton|83.798|ng|3.00|115.78|119.93|3.749|1898|From the Greek kryptos, "hidden"; used in some high-power flash lamps.
Rb|Rubidium|85.468|am|0.82|312.45|961|1.532|1861|Rubidium atomic clocks help keep GPS satellites on time.
Sr|Strontium|87.62|ae|0.95|1050|1650|2.64|1790|Burns crimson red in fireworks and road flares.
Y|Yttrium|88.906|tm|1.22|1799|3203|4.472|1794|Named after Ytterby, a Swedish village that gave its name to four elements.
Zr|Zirconium|91.224|tm|1.33|2128|4650|6.52|1789|Cubic zirconia, the popular diamond look-alike, is zirconium dioxide.
Nb|Niobium|92.906|tm|1.6|2750|5017|8.57|1801|Niobium-titanium superconducting magnets power MRI scanners.
Mo|Molybdenum|95.95|tm|2.16|2896|4912|10.28|1778|Keeps its strength when red-hot; vital to high-strength steels.
Tc|Technetium|98|tm|1.9|2430|4538|11|1937|The first element made artificially — it has no stable isotopes.
Ru|Ruthenium|101.07|tm|2.2|2607|4423|12.45|1844|A hard platinum-group metal used in electrical contacts.
Rh|Rhodium|102.91|tm|2.28|2237|3968|12.41|1804|One of the rarest precious metals; a key catalyst in car exhausts.
Pd|Palladium|106.42|tm|2.20|1828.05|3236|12.023|1802|Can soak up hundreds of times its own volume of hydrogen.
Ag|Silver|107.87|tm|1.93|1234.93|2435|10.49|0|The best electrical and thermal conductor of any element.
Cd|Cadmium|112.41|tm|1.69|594.22|1040|8.65|1817|A toxic metal once common in nickel-cadmium rechargeable batteries.
In|Indium|114.82|pt|1.78|429.75|2345|7.31|1863|Indium tin oxide makes touchscreens conductive yet transparent.
Sn|Tin|118.71|pt|1.96|505.08|2875|7.265|0|Alloyed with copper it makes bronze, which gave its name to an age.
Sb|Antimony|121.76|md|2.05|903.78|1908|6.697|0|Ancient Egyptians used its sulfide, stibnite, as black eyeliner.
Te|Tellurium|127.60|md|2.1|722.66|1261|6.24|1782|One of the rarest stable elements in Earth's crust; used in thin-film solar panels.
I|Iodine|126.90|ha|2.66|386.85|457.4|4.933|1811|Your thyroid needs it; when heated it turns straight into a violet vapor.
Xe|Xenon|131.29|ng|2.6|161.4|165.051|5.894|1898|Lights bright car headlamps and drives ion thrusters on spacecraft.
Cs|Cesium|132.91|am|0.79|301.7|944|1.93|1860|Defines the second: 9,192,631,770 ticks of a cesium atom.
Ba|Barium|137.33|ae|0.89|1000|2118|3.51|1772|A barium sulfate drink makes the gut visible on X-rays.
La|Lanthanum|138.91|ln|1.10|1193|3737|6.162|1838|Used in high-quality camera lenses and nickel-metal hydride batteries.
Ce|Cerium|140.12|ln|1.12|1068|3716|6.770|1803|The most abundant rare earth; it makes the sparks in lighter flints.
Pr|Praseodymium|140.91|ln|1.13|1208|3403|6.77|1885|Tints glass yellow-green and shields glassblowers' eyes.
Nd|Neodymium|144.24|ln|1.14|1297|3347|7.01|1885|Neodymium magnets are the strongest permanent magnets you can buy.
Pm|Promethium|145|ln|1.13|1315|3273|7.26|1945|The only lanthanide with no stable isotopes.
Sm|Samarium|150.36|ln|1.17|1345|2173|7.52|1879|Samarium-cobalt magnets keep working at high temperatures.
Eu|Europium|151.96|ln|1.2|1099|1802|5.264|1901|Its phosphors make anti-counterfeit marks on euro banknotes glow under UV light.
Gd|Gadolinium|157.25|ln|1.20|1585|3546|7.90|1880|Injected as a contrast agent to sharpen MRI scans.
Tb|Terbium|158.93|ln|1.2|1629|3503|8.23|1843|Its green phosphors light up screens and fluorescent lamps.
Dy|Dysprosium|162.50|ln|1.22|1680|2840|8.540|1886|Added to magnets in electric-car motors so they survive the heat.
Ho|Holmium|164.93|ln|1.23|1734|2993|8.79|1878|Has the highest magnetic moment of any natural element.
Er|Erbium|167.26|ln|1.24|1802|3141|9.066|1843|Erbium-doped amplifiers boost internet signals in undersea fiber cables.
Tm|Thulium|168.93|ln|1.25|1818|2223|9.32|1879|One of the least abundant rare earths; used in portable X-ray devices.
Yb|Ytterbium|173.05|ln|1.1|1097|1469|6.90|1878|Ytterbium atomic clocks are among the most precise ever built.
Lu|Lutetium|174.97|ln|1.27|1925|3675|9.841|1907|The densest and hardest of the lanthanides.
Hf|Hafnium|178.49|tm|1.3|2506|4876|13.31|1923|Soaks up neutrons, so it goes into nuclear reactor control rods.
Ta|Tantalum|180.95|tm|1.5|3290|5731|16.69|1802|Shrugs off corrosion; tiny tantalum capacitors sit in most phones.
W|Tungsten|183.84|tm|2.36|3695|6203|19.25|1783|The highest melting point of any metal: 3,422 °C.
Re|Rhenium|186.21|tm|1.9|3459|5869|21.02|1925|The last stable element to be discovered; used in jet-engine superalloys.
Os|Osmium|190.23|tm|2.2|3306|5285|22.59|1803|The densest naturally occurring element.
Ir|Iridium|192.22|tm|2.20|2719|4403|22.56|1803|A thin iridium-rich layer in rocks marks the asteroid impact that ended the dinosaurs.
Pt|Platinum|195.08|tm|2.28|2041.4|4098|21.45|1735|A precious catalyst in car exhausts, fuel cells and jewelry.
Au|Gold|196.97|tm|2.54|1337.33|3243|19.3|0|So unreactive it's found as nuggets; one gram can be beaten into a square meter of leaf.
Hg|Mercury|200.59|tm|2.00|234.32|629.88|13.534|0|The only metal that is liquid at room temperature.
Tl|Thallium|204.38|pt|1.62|577|1746|11.85|1861|Highly toxic; named for the bright green line in its spectrum.
Pb|Lead|207.2|pt|1.87|600.61|2022|11.34|0|Romans piped water with it — "plumbing" comes from its Latin name, plumbum.
Bi|Bismuth|208.98|pt|2.02|544.7|1837|9.78|1753|Grows iridescent, staircase-shaped crystals; the active part of pink stomach remedies.
Po|Polonium|209|pt|2.0|527|1235|9.196|1898|Discovered by Marie and Pierre Curie and named after Poland.
At|Astatine|210|ha|2.2|575|610||1940|One of the rarest natural elements — only traces exist on Earth at any moment.
Rn|Radon|222|ng|2.2|202|211.3|9.73|1899|A radioactive gas that seeps from rocks into basements.
Fr|Francium|223|am|0.79|300|950||1939|Its longest-lived isotope lasts only about 22 minutes.
Ra|Radium|226|ae|0.9|973|2010|5.5|1898|Once painted on glow-in-the-dark watch dials, with tragic results for the workers.
Ac|Actinium|227|ac|1.1|1500|3500|10|1899|So radioactive it glows a pale blue in the dark.
Th|Thorium|232.04|ac|1.3|2023|5061|11.7|1829|About three times more abundant than uranium; studied as a nuclear fuel.
Pa|Protactinium|231.04|ac|1.5|1841|4300|15.37|1913|One of the rarest and most expensive natural elements.
U|Uranium|238.03|ac|1.38|1405.3|4404|19.1|1789|The fuel of nuclear power plants.
Np|Neptunium|237|ac|1.36|912|4447|20.45|1940|The first element heavier than uranium ever made; named after Neptune.
Pu|Plutonium|244|ac|1.28|912.5|3505|19.816|1940|Named after Pluto; plutonium-238 powers deep-space probes.
Am|Americium|243|ac|1.13|1449|2880|12|1944|A speck of americium-241 sits inside most household smoke detectors.
Cm|Curium|247|ac|1.28|1613|3383|13.51|1944|Named for the Curies; curium sources analyze rocks on Mars rovers.
Bk|Berkelium|247|ac|1.3|1259|2900|14.78|1949|Named after Berkeley, California, where it was first made.
Cf|Californium|251|ac|1.3|1173|1743|15.1|1950|A powerful neutron source used to start up nuclear reactors.
Es|Einsteinium|252|ac|1.3|1133||8.84|1952|First found in the debris of the first hydrogen bomb test.
Fm|Fermium|257|ac|1.3||||1952|Also found in hydrogen-bomb debris; named after Enrico Fermi.
Md|Mendelevium|258|ac|1.3||||1955|Named after Dmitri Mendeleev, father of the periodic table.
No|Nobelium|259|ac|1.3||||1966|Named after Alfred Nobel, founder of the Nobel Prizes.
Lr|Lawrencium|266|ac|||||1961|Named after Ernest Lawrence, inventor of the cyclotron.
Rf|Rutherfordium|267|tm|||||1969|The first transactinide element; named after Ernest Rutherford.
Db|Dubnium|268|tm|||||1970|Named after Dubna, Russia, home of a major nuclear research center.
Sg|Seaborgium|269|tm|||||1974|Named after Glenn Seaborg while he was still alive — a rare honor.
Bh|Bohrium|270|tm|||||1981|Named after Niels Bohr, pioneer of atomic structure.
Hs|Hassium|269|tm|||||1984|Named after the German state of Hesse (Latin: Hassia).
Mt|Meitnerium|278|tm|||||1982|Named after Lise Meitner, who helped explain nuclear fission.
Ds|Darmstadtium|281|tm|||||1994|Named after Darmstadt, Germany, where it was first made.
Rg|Roentgenium|282|tm|||||1994|Named after Wilhelm Röntgen, discoverer of X-rays.
Cn|Copernicium|285|tm|||||1996|Named after the astronomer Nicolaus Copernicus.
Nh|Nihonium|286|pt|||||2004|The first element discovered in Asia; named after Japan (Nihon).
Fl|Flerovium|289|pt|||||1999|Named after the Flerov Laboratory of Nuclear Reactions in Dubna.
Mc|Moscovium|290|pt|||||2003|Named after the Moscow region.
Lv|Livermorium|293|pt|||||2000|Named after Lawrence Livermore National Laboratory in California.
Ts|Tennessine|294|ha|||||2010|Named after Tennessee, home of Oak Ridge National Laboratory.
Og|Oganesson|294|ng|||||2002|The heaviest element known; named after Yuri Oganessian.`

  const CATS = {
    am: { label: 'Alkali metal', short: 'Alkali', c: '#f43f5e' },
    ae: { label: 'Alkaline earth metal', short: 'Alkaline earth', c: '#f97316' },
    tm: { label: 'Transition metal', short: 'Transition', c: '#eab308' },
    pt: { label: 'Post-transition metal', short: 'Post-transition', c: '#22c55e' },
    md: { label: 'Metalloid', short: 'Metalloid', c: '#14b8a6' },
    nm: { label: 'Reactive nonmetal', short: 'Nonmetal', c: '#3b82f6' },
    ha: { label: 'Halogen', short: 'Halogen', c: '#06b6d4' },
    ng: { label: 'Noble gas', short: 'Noble gas', c: '#8b5cf6' },
    ln: { label: 'Lanthanide', short: 'Lanthanide', c: '#ec4899' },
    ac: { label: 'Actinide', short: 'Actinide', c: '#d946ef' }
  }
  const ORDER = ['1s', '2s', '2p', '3s', '3p', '4s', '3d', '4p', '5s', '4d', '5p', '6s', '4f', '5d', '6p', '7s', '5f', '6d', '7p']
  const CAP = { s: 2, p: 6, d: 10, f: 14 }
  const LIDX = { s: 0, p: 1, d: 2, f: 3 }
  const DS = { '4s': -1, '3d': 1 }, D5 = { '5s': -1, '4d': 1 }, LF = { '4f': -1, '5d': 1 }, AF = { '5f': -1, '6d': 1 }, PT = { '6s': -1, '5d': 1 }
  const EXC = { 24: DS, 29: DS, 41: D5, 42: D5, 44: D5, 45: D5, 46: { '5s': -2, '4d': 2 }, 47: D5, 57: LF, 58: LF, 64: LF, 78: PT, 79: PT, 89: AF, 90: { '5f': -2, '6d': 2 }, 91: AF, 92: AF, 93: AF, 96: AF, 103: { '6d': -1, '7p': 1 } }
  const NOBLE = [[2, '1s', 'He'], [10, '2p', 'Ne'], [18, '3p', 'Ar'], [36, '4p', 'Kr'], [54, '5p', 'Xe'], [86, '6p', 'Rn']]

  function position(z) {
    if (z === 1) return [1, 1]
    if (z === 2) return [1, 18]
    if (z <= 18) { const p = z <= 10 ? 2 : 3, i = z - (p === 2 ? 3 : 11); return [p, i < 2 ? i + 1 : i + 11] }
    if (z <= 54) { const p = z <= 36 ? 4 : 5; return [p, z - (p === 4 ? 19 : 37) + 1] }
    const p = z <= 86 ? 6 : 7, i = z - (p === 6 ? 55 : 87)
    if (i < 2) return [p, i + 1]
    if (i <= 16) return [p === 6 ? 9 : 10, i + 1]
    return [p, i - 13]
  }
  function electrons(z) {
    let left = z; const occ = {}; let last = '1s'
    for (const o of ORDER) { if (!left) break; const k = Math.min(CAP[o[1]], left); occ[o] = k; left -= k; last = o }
    const ex = EXC[z]; if (ex) for (const k in ex) occ[k] = (occ[k] || 0) + ex[k]
    const shells = []
    for (const o in occ) if (occ[o] > 0) { const nn = Number(o[0]); shells[nn - 1] = (shells[nn - 1] || 0) + occ[o] }
    for (let i = 0; i < shells.length; i++) shells[i] = shells[i] || 0
    let core = null
    for (const nb of NOBLE) if (nb[0] < z) core = nb
    const coreSet = new Set(core ? ORDER.slice(0, ORDER.indexOf(core[1]) + 1) : [])
    const rest = Object.keys(occ).filter((o) => occ[o] > 0 && !coreSet.has(o)).sort((a, b) => (a[0] - b[0]) || (LIDX[a[1]] - LIDX[b[1]]))
    const html = (core ? `<span class="core">[${core[2]}]</span> ` : '') + rest.map((o) => `${o}<sup>${occ[o]}</sup>`).join(' ')
    const plain = (core ? `[${core[2]}] ` : '') + rest.map((o) => `${o}${occ[o]}`).join(' ')
    return { html, plain, shells, block: last[1] }
  }
  const num = (s) => (s === '' || s == null ? null : Number(s))
  const EL = RAW.split('\n').map((line, i) => {
    const [sym, name, mass, cat, en, mp, bp, dens, year, fact] = line.split('|')
    const z = i + 1
    const [row, col] = position(z)
    const e = electrons(z)
    const fRow = row >= 9
    return {
      z, sym, name, mass: Number(mass), cat, en: num(en), mp: num(mp), bp: num(bp), dens: num(dens), year: Number(year), fact,
      row, col, period: fRow ? row - 3 : row, group: fRow ? null : col, block: e.block, conf: e, shells: e.shells,
      radio: z === 43 || z === 61 || z >= 84, synth: z === 43 || z === 61 || z >= 95, predicted: z >= 109,
      wholeMass: z === 43 || z === 61 || z >= 84 && z !== 90 && z !== 91 && z !== 92
    }
  })
  const byZ = (z) => EL[z - 1]

  // ── Persisted state ───────────────────────────────────────────────────────
  const S = ctx.state || {}
  const MODES = [['cat', 'Family'], ['state', 'State'], ['en', 'Electroneg.'], ['year', 'Discovery']]
  const NOW_Y = Math.max(2026, new Date().getFullYear())
  let mode = MODES.some((m) => m[0] === S.mode) ? S.mode : 'cat'
  let temp = Number.isFinite(S.temp) ? Math.max(0, Math.min(6000, S.temp)) : 298
  let year = Number.isFinite(S.year) ? Math.max(1600, Math.min(NOW_Y, S.year)) : 1869
  let zoom = !!S.zoom
  let catFilter = CATS[S.cat] ? S.cat : null
  let favs = new Set()
  let seen = new Set()
  let quizRec = { best: 0, played: 0, correct: 0 }
  let storeOk = null // null loading, true, false
  let storeErr = ''
  let quiz = null // { target, streak, lock, pool }
  let hot = 0 // element under the finger / last selected
  let playTimer = 0
  const save = (patch) => { try { ctx.setState?.(patch) } catch {} }

  // ── Theme ─────────────────────────────────────────────────────────────────
  const hexRgb = (h) => { const m = String(h || '').trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i); if (!m) return null; let s = m[1]; if (s.length === 3) s = s.split('').map((c) => c + c).join(''); return [0, 2, 4].map((k) => parseInt(s.slice(k, k + 2), 16)) }
  const lum = (h) => { const c = hexRgb(h); if (!c) return 1; const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
  function isDark() { const t = ctx.theme || {}; if (typeof t.dark === 'boolean') return t.dark; return lum(t.colors?.background) < 0.3 }
  let dark = isDark()

  // ── Styles ────────────────────────────────────────────────────────────────
  const style = document.createElement('style')
  style.textContent = `
#root.ptx{overflow:hidden!important;overflow:clip!important;padding-bottom:0!important}
#root.ptx>#ptx-app{overflow:hidden!important;min-height:0!important}
#root.ptx #ptx-app :is(p,h1,h2,h3,h4,li,label,button,span,b){overflow-wrap:normal}
#root.ptx svg,#root.ptx canvas{max-height:none!important;max-width:none!important}
#root.ptx #ptx-app .zgrid,#root.ptx #ptx-app .zgrid *,#root.ptx #ptx-app .seg,#root.ptx #ptx-app .presets,#root.ptx #ptx-app .zwrap,#root.ptx #ptx-app .loupe{max-width:none!important}
#ptx-app{--ac:#0e7490;--ac2:#06b6d4;--acbg:#0e7490;position:relative;display:flex;flex-direction:column;height:100%;width:100%;color:var(--tx);background:var(--page);
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Rounded","SF Pro Display",Inter,system-ui,sans-serif;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent}
#ptx-app.light{--page:color-mix(in srgb,var(--tbg) 93%,#cfe8ee);--card:var(--tbg);--line:rgba(14,116,144,.10);--shadow:0 1px 2px rgba(8,51,68,.05),0 10px 28px -12px rgba(8,51,68,.22);--soft:rgba(14,116,144,.07);--dot:rgba(14,116,144,.13);--tilemix:22%;--tiletx:58%}
#ptx-app.dark{--ac:#22d3ee;--ac2:#67e8f9;--page:var(--tbg);--card:color-mix(in srgb,var(--tbg) 92%,#7dd3fc);--line:rgba(255,255,255,.08);--shadow:none;--soft:rgba(255,255,255,.065);--dot:rgba(103,232,249,.07);--tilemix:30%;--tiletx:72%}
#ptx-app .mut{color:color-mix(in srgb,var(--tx) 58%,transparent)}
#ptx-app button{font:inherit;color:inherit;background:none;border:0;padding:0;cursor:pointer;-webkit-user-select:none;user-select:none;transition:transform .14s ease,background .2s,opacity .2s,color .2s}
#root.ptx #ptx-app button{font-size:15px;min-width:0}
#ptx-app button:active{transform:scale(.96)}
#ptx-app .scroll{flex:1 1 auto;min-height:0;overflow:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:12px 12px max(24px,env(safe-area-inset-bottom));
  background-image:radial-gradient(var(--dot) 1px,transparent 1.2px);background-size:16px 16px;background-attachment:local}
#ptx-app .top{display:flex;align-items:center;gap:10px;padding:0 4px;margin-bottom:12px}
#ptx-app .logo{position:relative;flex:0 0 46px;width:46px;height:50px;border-radius:13px;color:#fff;background:linear-gradient(150deg,#06b6d4,#0e7490 62%,#155e75);box-shadow:0 8px 20px -8px rgba(6,182,212,.7);display:flex;flex-direction:column;justify-content:center;align-items:center;line-height:1}
#ptx-app .logo i{position:absolute;left:6px;top:5px;font-style:normal;font-size:9px;font-weight:800;opacity:.85}
#ptx-app .logo b{font-size:21px;font-weight:850;letter-spacing:-.03em;margin-top:5px}
#ptx-app .ttl{flex:1;min-width:0}
#ptx-app .ttl h1{margin:0;font-size:22px;font-weight:850;letter-spacing:-.03em;line-height:1.1;white-space:nowrap}
#ptx-app .ttl div{font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#root.ptx #ptx-app .ib{flex:0 0 44px;width:44px;height:44px;min-height:44px;border-radius:14px;display:grid;place-items:center;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#root.ptx #ptx-app .ib.on{background:var(--acbg);color:#fff;border-color:transparent}
#ptx-app .seg{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin:0 -12px 10px;padding:2px 12px;touch-action:pan-x}
#ptx-app .seg::-webkit-scrollbar{display:none}
#root.ptx #ptx-app .chip{flex:1 0 auto;min-height:40px;padding:0 10px;border-radius:999px;font-size:14px;font-weight:700;white-space:nowrap;background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow)}
#root.ptx #ptx-app .chip.on{background:var(--tx);color:var(--tbg);border-color:transparent}
#ptx-app .card{background:var(--card);border:1px solid var(--line);box-shadow:var(--shadow);border-radius:22px;padding:14px;margin-bottom:12px}
#ptx-app .tcard{position:relative;padding:10px 8px 8px}
#ptx-app .tbl{position:relative;container-type:inline-size;display:grid;grid-template-columns:repeat(18,minmax(0,1fr));gap:2px;touch-action:none;-webkit-user-select:none;user-select:none}
#ptx-app .tbl .gap{grid-column:1/-1;height:5px}
#ptx-app .el{position:relative;aspect-ratio:1/1.22;border-radius:4px;display:grid;place-items:center;background:var(--tb);color:var(--tt);transition:background .35s,color .35s,opacity .25s,transform .12s,box-shadow .2s;font-weight:800;font-size:9.5px;font-size:min(10.5px,2.75cqw);letter-spacing:-.03em;line-height:1}
#ptx-app .el.ghost{background:transparent;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--tx) 14%,transparent);color:color-mix(in srgb,var(--tx) 22%,transparent)}
#ptx-app .el.dim{opacity:.18}
#ptx-app .el.hot{transform:scale(1.18);z-index:3;box-shadow:0 0 0 2px var(--ac),0 6px 14px -4px rgba(0,0,0,.35)}
#ptx-app .el.new{box-shadow:0 0 0 1.5px var(--ac)}
#ptx-app .el.ok{animation:ptx-ok .7s ease}
#ptx-app .el.bad{animation:ptx-bad .5s ease}
#ptx-app .el.ans{animation:ptx-ans 1s ease 2}
#ptx-app .el.ph{font-size:6.5px;font-size:min(8px,1.9cqw);font-weight:700;opacity:.8}
#ptx-app .insp{grid-column:3/13;grid-row:1/4;display:flex;align-items:center;gap:8px;padding:2px 6px 6px;min-width:0;pointer-events:none}
#ptx-app .itile{flex:0 0 auto;width:min(58px,15cqw);aspect-ratio:1/1.12;border-radius:9px;background:var(--tb);color:var(--tt);display:flex;flex-direction:column;justify-content:center;align-items:center;position:relative;line-height:1;transition:background .3s,color .3s}
#ptx-app .itile i{position:absolute;left:5px;top:4px;font-style:normal;font-size:9px;font-weight:800}
#ptx-app .itile b{font-size:min(23px,6cqw);font-weight:850;letter-spacing:-.03em;margin-top:4px}
#ptx-app .iinfo{min-width:0;line-height:1.2}
#ptx-app .iinfo b{display:block;font-size:min(15px,3.9cqw);font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ptx-app .iinfo span{display:block;font-size:min(11.5px,3cqw);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ptx-app .iinfo .k{font-size:min(10px,2.6cqw);font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:var(--ac)}
#ptx-app .loupe{position:absolute;left:50%;top:0;z-index:6;width:58px;height:66px;border-radius:14px;pointer-events:none;background:var(--tb);color:var(--tt);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1;box-shadow:0 0 0 2px var(--card),0 12px 26px -6px rgba(0,0,0,.45);transform:translate(-50%,-100%);opacity:0;transition:opacity .12s}
#ptx-app .loupe.on{opacity:1}
#ptx-app .loupe i{font-style:normal;font-size:10px;font-weight:800;opacity:.8}
#ptx-app .loupe b{font-size:25px;font-weight:850;letter-spacing:-.03em;margin:2px 0}
#ptx-app .loupe span{font-size:8.5px;font-weight:700;max-width:54px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ptx-app .zwrap{overflow-x:auto;overflow-y:hidden;margin:0 -8px;padding:4px 8px 6px;touch-action:pan-x pan-y;overscroll-behavior-x:contain}
#ptx-app .zgrid{display:grid;grid-template-columns:repeat(18,56px);gap:3px;width:max-content}
#ptx-app .zgrid .gap{grid-column:1/-1;height:8px}
#ptx-app .zgrid .el{aspect-ratio:auto;height:60px;border-radius:9px;display:flex;flex-direction:column;justify-content:center;align-items:center;font-size:18px;cursor:pointer;gap:1px}
#ptx-app .zgrid .el i{position:absolute;left:5px;top:4px;font-style:normal;font-size:9px;font-weight:800;opacity:.85}
#ptx-app .zgrid .el{overflow:hidden}
#root.ptx #ptx-app .zgrid .el small{display:block;width:100%;max-width:100%!important;padding:0 3px;text-align:center;font-size:7.5px;font-weight:650;letter-spacing:-.01em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.85}
#ptx-app .zgrid .el.hot{overflow:visible}
#ptx-app .zgrid .el.ph{font-size:10px}
#ptx-app .zgrid .insp{padding:6px 10px;gap:14px}
#ptx-app .zgrid .itile{width:96px}
#ptx-app .zgrid .itile b{font-size:36px}
#ptx-app .zgrid .itile i{font-size:12px;left:8px;top:7px}
#ptx-app .zgrid .iinfo b{font-size:22px}
#ptx-app .zgrid .iinfo span{font-size:14px}
#ptx-app .zgrid .iinfo .k{font-size:12px}
#ptx-app .thint{display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:8px 4px 0}
#ptx-app .ctl h2,#ptx-app .card h2{margin:0 0 10px;font-size:15px;font-weight:800;display:flex;align-items:center;gap:8px;letter-spacing:-.01em}
#ptx-app .card h2 .r{margin-left:auto;font-size:13px;font-weight:650}
#ptx-app .legend{display:flex;flex-wrap:wrap;gap:6px}
#root.ptx #ptx-app .lg{display:inline-flex;align-items:center;gap:7px;min-height:34px;padding:0 11px 0 9px;border-radius:999px;font-size:13px;font-weight:700;background:var(--soft);white-space:nowrap}
#ptx-app .lg i{width:11px;height:11px;border-radius:4px;background:var(--sw);flex:0 0 11px}
#ptx-app .lg em{font-style:normal;font-weight:650;opacity:.6}
#root.ptx #ptx-app .lg.on{background:color-mix(in srgb,var(--sw) 26%,var(--card));box-shadow:inset 0 0 0 1.5px var(--sw)}
#ptx-app .big{font-size:30px;font-weight:850;letter-spacing:-.035em;line-height:1.05;white-space:nowrap}
#ptx-app .bigrow{display:flex;align-items:flex-end;justify-content:space-between;gap:10px;margin-bottom:8px}
#ptx-app .bigrow .mut{font-size:13px;text-align:right;line-height:1.35}
#ptx-app input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:36px;min-height:36px!important;background:transparent;margin:2px 0 8px;touch-action:pan-y}
#ptx-app input[type=range]::-webkit-slider-runnable-track{height:10px;border-radius:5px;background:var(--trk)}
#ptx-app input[type=range]::-moz-range-track{height:10px;border-radius:5px;background:var(--trk)}
#ptx-app input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:28px;height:28px;border-radius:50%;margin-top:-9px;background:#fff;border:0;box-shadow:0 0 0 1px rgba(0,0,0,.08),0 3px 10px rgba(0,0,0,.28)}
#ptx-app input[type=range]::-moz-range-thumb{width:28px;height:28px;border-radius:50%;background:#fff;border:0;box-shadow:0 3px 10px rgba(0,0,0,.28)}
#ptx-app .presets{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;margin:0 -14px;padding:0 14px 2px}
#ptx-app .presets::-webkit-scrollbar{display:none}
#root.ptx #ptx-app .pz{flex:0 0 auto;min-height:36px;padding:0 12px;border-radius:12px;font-size:13px;font-weight:700;background:var(--soft);white-space:nowrap}
#root.ptx #ptx-app .pz.on{background:var(--acbg);color:#fff}
#ptx-app .counts{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-top:10px}
#ptx-app .counts div{border-radius:12px;padding:8px 8px 7px;background:var(--soft);min-width:0}
#ptx-app .counts b{display:block;font-size:18px;font-weight:850;line-height:1.1}
#ptx-app .counts span{font-size:11.5px;font-weight:650;display:flex;align-items:center;gap:5px;white-space:nowrap}
#ptx-app .counts span i{width:8px;height:8px;border-radius:3px;background:var(--sw);flex:0 0 8px}
#ptx-app .grad{height:12px;border-radius:6px;margin:4px 0 6px}
#ptx-app .gradl{display:flex;justify-content:space-between;font-size:12px}
#ptx-app .ctlrow{display:flex;gap:8px;align-items:center}
#root.ptx #ptx-app .btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 18px;border-radius:15px;font-size:15.5px;font-weight:750;white-space:nowrap}
#ptx-app .btn.pri{color:#fff;background:linear-gradient(140deg,#0891b2,#155e75);box-shadow:0 10px 22px -10px rgba(6,182,212,.75)}
#ptx-app .btn.sec{background:var(--soft)}
#ptx-app .btn.wide{width:100%}
#ptx-app .fact{font-size:13.5px;line-height:1.45;margin:8px 0 0}
#ptx-app .eod{display:flex;gap:12px;align-items:center;cursor:pointer}
#ptx-app .eod .bohr{flex:0 0 120px;width:120px;height:120px}
#ptx-app .eod .txt{min-width:0;flex:1}
#ptx-app .eod .k{font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:var(--ac)}
#ptx-app .eod h3{margin:3px 0 2px;font-size:22px;font-weight:850;letter-spacing:-.03em;line-height:1.1}
#ptx-app .eod .sub{font-size:13px}
#ptx-app .eod p{margin:6px 0 0;font-size:13.5px;line-height:1.4;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
#ptx-app .bohr .orb{transform-origin:50% 50%;animation:ptx-spin var(--d) linear infinite;animation-direction:var(--dir)}
#ptx-app[data-paused] .bohr .orb{animation-play-state:paused}
#ptx-app .bohr circle.ring{fill:none;stroke:color-mix(in srgb,var(--tx) 16%,transparent);stroke-width:1}
#ptx-app .bohr .nuc{fill:var(--nc)}
#ptx-app .bohr .e{fill:var(--ec)}
#ptx-app .bohr text{font-weight:850;font-size:15px;fill:#fff;letter-spacing:-.03em}
#ptx-app .prog{display:flex;gap:14px;align-items:center}
#ptx-app .ring{flex:0 0 64px;width:64px;height:64px}
#ptx-app .prog .pt{flex:1;min-width:0}
#ptx-app .prog b{font-size:20px;font-weight:850;letter-spacing:-.02em}
#ptx-app .prog .mut{font-size:13px;line-height:1.35}
#ptx-app .stats{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0}
#ptx-app .stats div{background:var(--soft);border-radius:14px;padding:9px 10px;min-width:0}
#ptx-app .stats b{display:block;font-size:19px;font-weight:850;white-space:nowrap}
#ptx-app .stats span{font-size:11.5px;font-weight:600}
#ptx-app .favs{display:flex;flex-wrap:wrap;gap:8px}
#ptx-app .ft{position:relative;width:62px;height:70px;border-radius:13px;background:var(--tb);color:var(--tt);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1;cursor:pointer;animation:ptx-in .35s ease both;animation-delay:calc(var(--i) * 35ms)}
#ptx-app .ft:active{transform:scale(.95)}
#ptx-app .ft i{position:absolute;left:6px;top:5px;font-style:normal;font-size:9.5px;font-weight:800;opacity:.85}
#ptx-app .ft b{font-size:22px;font-weight:850;letter-spacing:-.03em;margin-top:6px}
#ptx-app .ft small{font-size:8.5px;font-weight:700;margin-top:3px;max-width:56px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#ptx-app .empty{font-size:13.5px;line-height:1.4;padding:4px 0}
#ptx-app .quizbar{display:flex;align-items:center;gap:10px}
#ptx-app .quizbar .q{flex:1;min-width:0}
#ptx-app .quizbar .q b{display:block;font-size:20px;font-weight:850;letter-spacing:-.02em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ptx-app .quizbar .q span{font-size:12.5px}
#ptx-app .streak{flex:0 0 auto;min-width:54px;height:54px;border-radius:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;background:color-mix(in srgb,var(--ac) 14%,transparent);color:var(--ac);line-height:1}
#ptx-app .streak b{font-size:22px;font-weight:850}
#ptx-app .streak span{font-size:9.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;margin-top:3px}
#ptx-app .streak.pop{animation:ptx-pop .4s ease}
#ptx-app .qmsg{font-size:13px;margin-top:8px;min-height:18px}
#ptx-app .qmsg.good{color:#16a34a}#ptx-app.dark .qmsg.good{color:#4ade80}
#ptx-app .qmsg.bad{color:#e11d48}#ptx-app.dark .qmsg.bad{color:#fb7185}
#ptx-app .banner{display:flex;align-items:center;gap:10px;font-size:13px;padding:10px 12px;border-radius:16px;background:color-mix(in srgb,#f43f5e 12%,var(--card));margin-bottom:12px}
#ptx-app .banner span{flex:1;min-width:0}
#root.ptx #ptx-app .banner button{min-height:36px;padding:0 12px;border-radius:11px;font-size:13px;font-weight:750;background:var(--card)}
#ptx-app .layer{position:absolute;inset:0;z-index:20;display:flex;flex-direction:column;justify-content:flex-end}
#ptx-app .scrim{position:absolute;inset:0;background:rgba(2,16,22,.45);opacity:0;transition:opacity .28s}
#root.ptx #ptx-app .sheet{max-width:none!important;max-height:93%!important}
#ptx-app .sheet{position:relative;width:100%;overflow:auto;overscroll-behavior:contain;background:var(--card);border-radius:26px 26px 0 0;border-top:1px solid var(--line);box-shadow:0 -10px 40px rgba(0,0,0,.22);transform:translateY(105%);transition:transform .34s cubic-bezier(.2,.9,.25,1);padding:0 16px max(18px,env(safe-area-inset-bottom))}
#ptx-app.dark .sheet{background:color-mix(in srgb,var(--tbg) 88%,#7dd3fc)}
#ptx-app .layer.open .scrim{opacity:1}
#ptx-app .layer.open .sheet{transform:translateY(0)}
#ptx-app .sheet.drag{transition:none}
#ptx-app .grab{display:flex;justify-content:center;padding:8px 0 10px;touch-action:none;position:sticky;top:0;z-index:2;background:inherit}
#ptx-app .grab span{width:38px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--tx) 22%,transparent)}
#ptx-app .shead{display:flex;gap:14px;align-items:center}
#ptx-app .stile{position:relative;flex:0 0 92px;width:92px;height:104px;border-radius:20px;background:var(--tb);color:var(--tt);display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1;box-shadow:0 12px 26px -14px var(--tt)}
#ptx-app .stile i{position:absolute;left:9px;top:8px;font-style:normal;font-size:13px;font-weight:800}
#ptx-app .stile b{font-size:40px;font-weight:850;letter-spacing:-.04em;margin-top:6px}
#ptx-app .stile small{font-size:11px;font-weight:700;margin-top:5px;opacity:.85}
#ptx-app .sname{flex:1;min-width:0}
#ptx-app .sname h3{margin:0;font-size:27px;font-weight:850;letter-spacing:-.035em;line-height:1.08;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ptx-app .pill{display:inline-flex;align-items:center;gap:6px;margin-top:7px;padding:4px 10px;border-radius:999px;font-size:12.5px;font-weight:750;background:color-mix(in srgb,var(--sw) 18%,transparent);color:var(--tt)}
#ptx-app .pill i{width:8px;height:8px;border-radius:50%;background:var(--sw)}
#ptx-app .badges{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px}
#ptx-app .badge{font-size:11px;font-weight:800;letter-spacing:.04em;padding:3px 8px;border-radius:7px;background:var(--soft)}
#ptx-app .badge.rad{background:color-mix(in srgb,#eab308 22%,transparent);color:color-mix(in srgb,#a16207 80%,var(--tx))}
#ptx-app.dark .badge.rad{color:#fde047}
#root.ptx #ptx-app .star{flex:0 0 46px;width:46px;height:46px;min-height:46px;border-radius:15px;display:grid;place-items:center;background:var(--soft);align-self:flex-start}
#root.ptx #ptx-app .star.on{color:#f59e0b;background:color-mix(in srgb,#f59e0b 16%,transparent)}
#ptx-app .star.on svg path{fill:currentColor}
#ptx-app .star.burst{animation:ptx-pop .45s ease}
#ptx-app .atom{display:flex;gap:12px;align-items:center;margin:16px 0 12px;padding:12px;border-radius:20px;background:var(--soft)}
#ptx-app .atom .bohr{flex:0 0 132px;width:132px;height:132px}
#ptx-app .atom .cf{min-width:0;flex:1}
#ptx-app .atom .k{font-size:11px;font-weight:800;letter-spacing:.07em;text-transform:uppercase}
#ptx-app .atom .cfg{font-size:16px;font-weight:700;line-height:1.5;margin:3px 0 8px;word-spacing:1px}
#ptx-app .atom .cfg sup{font-size:10.5px;font-weight:800;margin-left:1px}
#ptx-app .atom .cfg .core{color:var(--ac);font-weight:800}
#ptx-app .atom .sh{font-size:14px;font-weight:750}
#ptx-app .props{display:grid;grid-template-columns:1fr 1fr;gap:8px}
#ptx-app .prop{border-radius:15px;padding:10px 12px;border:1px solid var(--line);background:var(--card);min-width:0}
#ptx-app.light .prop{background:color-mix(in srgb,var(--tbg) 96%,#0e7490)}
#ptx-app .prop span{display:block;font-size:11.5px;font-weight:650}
#ptx-app .prop b{display:block;font-size:16.5px;font-weight:800;letter-spacing:-.01em;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ptx-app .prop small{display:block;font-size:11.5px;margin-top:1px;line-height:1.3}
#ptx-app .sfact{margin:14px 0 4px;font-size:15px;line-height:1.5;padding-left:12px;border-left:3px solid var(--sw)}
#ptx-app .snav{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:16px}
#root.ptx #ptx-app .snav button{min-height:54px;border-radius:16px;background:var(--soft);display:flex;align-items:center;gap:8px;padding:0 12px;font-size:14px;font-weight:700;text-align:left;min-width:0}
#ptx-app .snav button span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#ptx-app .snav button small{display:block;font-size:11px;font-weight:650;opacity:.6}
#ptx-app .snav .nx{justify-content:flex-end;text-align:right}
#ptx-app .srch{display:flex;gap:8px;align-items:center;margin:4px 0 10px}
#ptx-app .srch input{flex:1;min-width:0;height:48px;border-radius:15px;border:1px solid var(--line);background:var(--soft);color:var(--tx);padding:0 14px;font-size:16px;outline:none}
#ptx-app .srch input:focus{box-shadow:0 0 0 2px var(--ac)}
#ptx-app .res{display:flex;flex-direction:column;gap:2px;min-height:200px}
#root.ptx #ptx-app .rr{display:flex;align-items:center;gap:12px;min-height:52px;padding:4px 6px;border-radius:14px;text-align:left;width:100%}
#ptx-app .rr:active{background:var(--soft)}
#ptx-app .rr .mt{flex:0 0 40px;width:40px;height:44px;border-radius:10px;background:var(--tb);color:var(--tt);display:grid;place-items:center;font-weight:850;font-size:17px}
#ptx-app .rr .nm{flex:1;min-width:0;font-weight:700;font-size:15.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ptx-app .rr .nm small{display:block;font-size:12px;font-weight:600;opacity:.6}
#ptx-app .rr .zz{font-weight:800;font-size:14px;opacity:.55}
#ptx-app .confetti{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:40}
#ptx-app .toast{position:absolute;left:50%;bottom:max(22px,env(safe-area-inset-bottom));transform:translate(-50%,20px);opacity:0;z-index:30;padding:10px 16px;border-radius:14px;background:var(--tx);color:var(--tbg);font-size:14px;font-weight:700;white-space:nowrap;transition:opacity .25s,transform .25s;pointer-events:none}
#ptx-app .toast.on{opacity:1;transform:translate(-50%,0)}
#ptx-app .in{animation:ptx-in .4s ease both;animation-delay:calc(var(--i,0) * 60ms)}
@keyframes ptx-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@keyframes ptx-spin{to{transform:rotate(360deg)}}
@keyframes ptx-pop{0%{transform:scale(1)}40%{transform:scale(1.22)}100%{transform:scale(1)}}
@keyframes ptx-ok{0%{box-shadow:0 0 0 0 #22c55e}30%{transform:scale(1.35);box-shadow:0 0 0 3px #22c55e}100%{transform:scale(1);box-shadow:0 0 0 0 transparent}}
@keyframes ptx-bad{20%,60%{transform:translateX(-2px)}40%,80%{transform:translateX(2px)}0%,100%{box-shadow:0 0 0 2px #f43f5e}}
@keyframes ptx-ans{0%,100%{box-shadow:0 0 0 0 transparent}50%{box-shadow:0 0 0 3px #22c55e;transform:scale(1.25)}}
@media (prefers-reduced-motion:reduce){#ptx-app *{animation:none!important;transition:none!important}}
`
  root.appendChild(style)

  const app = document.createElement('div')
  app.id = 'ptx-app'
  root.appendChild(app)
  function applyTheme() {
    dark = isDark()
    const c = ctx.theme?.colors || {}
    app.className = dark ? 'dark' : 'light'
    app.style.setProperty('--tbg', c.background || (dark ? '#0a0a0a' : '#ffffff'))
    app.style.setProperty('--tx', c.text || (dark ? '#e5e5e5' : '#171717'))
  }
  applyTheme()

  // ── Colors per mode ───────────────────────────────────────────────────────
  const catVars = (cat) => { const c = CATS[cat].c; return `--sw:${c};--tb:color-mix(in srgb,${c} var(--tilemix),var(--card));--tt:color-mix(in srgb,${c} var(--tiletx),var(--tx))` }
  const PHASE = { solid: { label: 'Solid', c: '#64748b' }, liquid: { label: 'Liquid', c: '#2563eb' }, gas: { label: 'Gas', c: '#f43f5e' }, unknown: { label: 'Unknown', c: '#a3a3a3' } }
  function phaseAt(e, T) {
    if (e.z === 2) return T >= e.bp ? 'gas' : 'liquid' // helium never freezes at 1 atm
    if (e.mp == null) return 'unknown'
    if (T < e.mp) return 'solid'
    if (e.bp == null) return 'unknown'
    return T >= e.bp ? 'gas' : 'liquid'
  }
  function heat(t) { // 0..1 → yellow → red → violet
    const h = 50 - t * 140, s = dark ? 72 : 88, l = dark ? 30 + t * 22 : 80 - t * 36
    const bg = `hsl(${(h + 360) % 360} ${s}% ${l}%)`
    const tx = dark ? '#fff' : (l < 58 ? '#fff' : '#3b1d00')
    return `--tb:${bg};--tt:${tx};--sw:${bg}`
  }
  function tileVars(e) {
    if (mode === 'state') { const p = PHASE[phaseAt(e, temp)].c; return `--sw:${p};--tb:color-mix(in srgb,${p} ${dark ? 42 : 26}%,var(--card));--tt:color-mix(in srgb,${p} ${dark ? 40 : 75}%,var(--tx))` }
    if (mode === 'en') return e.en == null ? '--tb:var(--soft);--tt:color-mix(in srgb,var(--tx) 45%,transparent);--sw:var(--soft)' : heat((e.en - 0.7) / (3.98 - 0.7))
    return catVars(e.cat)
  }
  const known = (e) => e.year === 0 || e.year <= year
  const tileClass = (e) => {
    let c = 'el'
    if (mode === 'year' && !known(e)) c += ' ghost'
    else if (mode === 'year' && e.year >= year - 12 && e.year > 0) c += ' new'
    if (mode === 'cat' && catFilter && e.cat !== catFilter) c += ' dim'
    if (mode === 'state' && phaseAt(e, temp) === 'unknown') c += ' dim'
    if (e.z === hot) c += ' hot'
    return c
  }

  // ── Bohr model (SVG, CSS-spun) ────────────────────────────────────────────
  function bohr(e, size = 132) {
    const sh = e.shells, cx = size / 2, n0 = sh.length
    const maxR = size / 2 - 5, minR = size * 0.2
    const step = n0 > 1 ? (maxR - minR) / (n0 - 1) : 0
    const nc = CATS[e.cat].c
    let out = `<svg class="bohr" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true" style="--nc:${nc};--ec:${dark ? '#67e8f9' : '#0e7490'}">`
    sh.forEach((cnt, i) => {
      const r = n0 > 1 ? minR + step * i : maxR * 0.8
      out += `<circle class="ring" cx="${cx}" cy="${cx}" r="${r.toFixed(1)}"/>`
      const dot = Math.max(1.6, Math.min(3.2, (2 * Math.PI * r) / cnt / 3.2))
      let dots = ''
      for (let k = 0; k < cnt; k++) { const a = (k / cnt) * Math.PI * 2 + i * 0.6; dots += `<circle class="e" cx="${(cx + r * Math.cos(a)).toFixed(1)}" cy="${(cx + r * Math.sin(a)).toFixed(1)}" r="${dot.toFixed(1)}"/>` }
      out += `<g class="orb" style="--d:${(10 + i * 5)}s;--dir:${i % 2 ? 'reverse' : 'normal'}">${dots}</g>`
    })
    out += `<circle class="nuc" cx="${cx}" cy="${cx}" r="${(minR * 0.72).toFixed(1)}"/><text x="${cx}" y="${cx + 5}" text-anchor="middle">${esc(e.sym)}</text></svg>`
    return out
  }

  // ── Formatting ────────────────────────────────────────────────────────────
  const fmtMass = (e) => e.wholeMass ? `[${e.mass}]` : n(e.mass, 4)
  const KtoC = (k) => k - 273.15
  const KtoF = (k) => (k - 273.15) * 9 / 5 + 32
  const tempLine = (k) => `${n(KtoC(k), 0)} °C · ${n(KtoF(k), 0)} °F`
  const yearTxt = (e) => e.year === 0 ? 'Antiquity' : String(e.year)
  const densTxt = (e) => e.dens == null ? '—' : `${n(e.dens, e.dens < 1 ? 4 : 3)} ${e.bp != null && e.bp < 273.15 ? 'g/L' : 'g/cm³'}`

  // ── Layout skeleton ───────────────────────────────────────────────────────
  app.innerHTML = `<div class="scroll"></div><div class="toast"></div>`
  const scroll = app.querySelector('.scroll')
  const toastEl = app.querySelector('.toast')
  let toastT = 0
  function toast(msg) { toastEl.textContent = msg; toastEl.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), 1800) }

  function tableCells(big) {
    let h = ''
    for (const e of EL) {
      h += `<div class="${tileClass(e)}" data-z="${e.z}" style="grid-row:${e.row};grid-column:${e.col};${tileVars(e)}">${big ? `<i>${e.z}</i>${esc(e.sym)}<small>${esc(e.name)}</small>` : esc(e.sym)}</div>`
    }
    h += `<div class="el ph" style="grid-row:6;grid-column:3;${catVars('ln')}">57–71</div><div class="el ph" style="grid-row:7;grid-column:3;${catVars('ac')}">89–103</div>`
    h += `<div class="gap" style="grid-row:8"></div><div class="insp"></div>`
    return h
  }
  function inspectorHTML() {
    if (quiz) {
      const t = byZ(quiz.target)
      return `<div class="itile" style="--tb:var(--acbg);--tt:#fff">${svg(IC.target, 26, 2)}</div><div class="iinfo"><span class="k">Find it</span><b>${esc(t.name)}</b><span class="mut">Tap its square${quiz.streak ? ` · streak ${quiz.streak}` : ''}</span></div>`
    }
    const e = byZ(hot || eodZ)
    const sub = mode === 'state' ? `${PHASE[phaseAt(e, temp)].label} at ${NUM.format(temp)} K`
      : mode === 'en' ? (e.en == null ? 'Electronegativity unknown' : `Electronegativity ${e.en.toFixed(2)}`)
        : mode === 'year' ? (e.year === 0 ? 'Known since antiquity' : `Discovered ${e.year}`)
          : CATS[e.cat].label
    return `<div class="itile" style="${tileVars(e)}"><i>${e.z}</i><b>${esc(e.sym)}</b></div><div class="iinfo"><span class="k">${hot ? 'Element' : 'Today'}</span><b>${esc(e.name)}</b><span class="mut">${esc(sub)}</span><span class="mut">${fmtMass(e)} u</span></div>`
  }

  const eodZ = (() => { const d = new Date(); const day = Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5); return ((day * 37) % 118) + 1 })()

  function controlsHTML() {
    if (quiz) {
      return `<div class="card ctl in"><div class="quizbar"><div class="q"><span class="mut">Where is…</span><b>${esc(byZ(quiz.target).name)}</b></div><div class="streak" data-streak><b>${quiz.streak}</b><span>Streak</span></div></div>
        <div class="qmsg ${quiz.msgK || ''}">${esc(quiz.msg || `Best streak ${quizRec.best}. Tap the table — drag to aim.`)}</div>
        <div class="ctlrow" style="margin-top:10px"><button class="btn sec" data-act="qskip" style="flex:1">Show me</button><button class="btn sec" data-act="qend" style="flex:1">End quiz</button></div></div>`
    }
    if (mode === 'state') {
      const counts = { solid: 0, liquid: 0, gas: 0, unknown: 0 }
      for (const e of EL) counts[phaseAt(e, temp)]++
      const pre = [[77, 'Liquid N₂'], [298, 'Room'], [373, 'Boiling water'], [1500, 'Lava'], [3000, 'Lightning'], [5772, 'Sun surface']]
      return `<div class="card ctl in"><div class="bigrow"><div class="big" data-temp>${NUM.format(temp)} K</div><div class="mut" data-tempsub>${tempLine(temp)}</div></div>
        <input type="range" min="0" max="1000" step="1" value="${Math.round(Math.sqrt(temp / 6000) * 1000)}" data-range="temp" aria-label="Temperature" style="--trk:linear-gradient(90deg,#60a5fa,#a5f3fc 22%,#fde68a 45%,#f97316 70%,#dc2626)">
        <div class="presets">${pre.map(([k, l]) => `<button class="pz ${Math.abs(temp - k) < 2 ? 'on' : ''}" data-temp="${k}">${l}</button>`).join('')}</div>
        <div class="counts">${['solid', 'liquid', 'gas', 'unknown'].map((p) => `<div style="--sw:${PHASE[p].c}"><b data-count="${p}">${counts[p]}</b><span><i></i>${PHASE[p].label}</span></div>`).join('')}</div></div>`
    }
    if (mode === 'en') {
      const stops = [0, 0.25, 0.5, 0.75, 1].map((t) => heat(t).match(/--tb:([^;]+)/)[1])
      return `<div class="card ctl in"><h2>Electronegativity <span class="r mut">Pauling scale</span></h2><div class="grad" style="background:linear-gradient(90deg,${stops.join(',')})"></div><div class="gradl mut"><span>0.79 · Cesium</span><span>3.98 · Fluorine</span></div>
        <p class="fact mut">How strongly an atom pulls shared electrons toward itself. It climbs toward the top right — noble gases mostly stay out of the game.</p></div>`
    }
    if (mode === 'year') {
      const cnt = EL.filter(known).length
      const fresh = EL.filter((e) => e.year > 0 && e.year <= year && e.year >= year - 12).sort((a, b) => b.year - a.year).slice(0, 3)
      const pre = [[1700, '1700'], [1800, '1800'], [1869, "Mendeleev's table"], [1900, '1900'], [1945, '1945'], [NOW_Y, 'Today']]
      return `<div class="card ctl in"><div class="bigrow"><div class="big" data-year>${year >= NOW_Y ? 'Today' : year}</div><div class="mut"><b data-known style="font-size:17px;color:var(--tx)">${cnt}</b> of 118 known</div></div>
        <div class="ctlrow"><button class="ib ${playTimer ? 'on' : ''}" data-act="play" aria-label="Play history">${svg(playTimer ? IC.pause : IC.play, 18)}</button><input type="range" min="1600" max="${NOW_Y}" step="1" value="${year}" data-range="year" aria-label="Year" style="margin:0;--trk:linear-gradient(90deg,color-mix(in srgb,var(--ac) 25%,transparent),var(--ac))"></div>
        <div class="presets" style="margin-top:8px">${pre.map(([y, l]) => `<button class="pz ${year === y ? 'on' : ''}" data-year="${y}">${l}</button>`).join('')}</div>
        <p class="fact mut" data-fresh>${fresh.length ? 'New: ' + fresh.map((e) => `${esc(e.name)} (${e.year})`).join(', ') : (year === 1869 ? 'Mendeleev left gaps for elements nobody had found yet — and predicted their properties.' : 'Outlined squares are still undiscovered.')}</p></div>`
    }
    const counts = {}; for (const e of EL) counts[e.cat] = (counts[e.cat] || 0) + 1
    return `<div class="card ctl in"><h2>Families <span class="r mut">${catFilter ? 'Tap again to show all' : 'Tap to highlight'}</span></h2><div class="legend">${Object.entries(CATS).map(([k, c]) => `<button class="lg ${catFilter === k ? 'on' : ''}" data-cat="${k}" style="--sw:${c.c}"><i></i>${c.short} <em>${counts[k]}</em></button>`).join('')}</div></div>`
  }

  function favCard() {
    const list = [...favs].sort((a, b) => a - b).map(byZ).filter(Boolean)
    const body = storeOk === false ? `<div class="empty mut" style="display:flex;align-items:center;gap:10px"><span style="flex:1">Couldn't load your saved elements.</span><button class="pz" data-act="retry">Retry</button></div>`
      : storeOk === null ? `<div class="empty mut">Loading…</div>`
        : list.length ? `<div class="favs">${list.map((e, i) => `<div class="ft" data-open="${e.z}" style="--i:${i};${catVars(e.cat)}"><i>${e.z}</i><b>${esc(e.sym)}</b><small>${esc(e.name)}</small></div>`).join('')}</div>`
          : `<div class="empty mut">Tap the star on any element sheet to pin it here.</div>`
    return `<div class="card in" style="--i:3"><h2>${svg(IC.star, 17)} Starred <span class="r mut">${list.length || ''}</span></h2>${body}</div>`
  }
  function progressCard() {
    const k = seen.size, r = 26, c = 2 * Math.PI * r, f = k / 118
    const acc = quizRec.played ? Math.round((quizRec.correct / quizRec.played) * 100) : null
    return `<div class="card in" style="--i:2"><div class="prog"><svg class="ring" viewBox="0 0 64 64" width="64" height="64"><circle cx="32" cy="32" r="${r}" fill="none" stroke="var(--soft)" stroke-width="7"/>${k ? '' : '<!--'}<circle cx="32" cy="32" r="${r}" fill="none" stroke="var(--ac)" stroke-width="7" stroke-linecap="round" stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 32 32)"/>${k ? '' : '-->'}<text x="32" y="37" text-anchor="middle" font-size="14" font-weight="850" fill="currentColor">${Math.round(f * 100)}%</text></svg>
      <div class="pt"><b>${k} of 118 explored</b><div class="mut">Every element sheet you open counts. Quiz yourself to lock them in.</div></div></div>
      <div class="stats"><div><b>${quizRec.best}</b><span class="mut">Best streak</span></div><div><b>${NUM.format(quizRec.played)}</b><span class="mut">Answers</span></div><div><b>${acc == null ? '—' : acc + '%'}</b><span class="mut">Accuracy</span></div></div>
      <button class="btn pri wide" data-act="quiz">${svg(IC.target, 19)} Play “Find it”</button></div>`
  }
  function eodCard() {
    const e = byZ(eodZ)
    return `<div class="card in" style="--i:1"><div class="eod" data-open="${e.z}">${bohr(e, 120)}<div class="txt"><div class="k">Element of the day</div><h3>${esc(e.name)}</h3><div class="sub mut">${e.z} · ${esc(e.sym)} · ${CATS[e.cat].label}</div><p class="mut">${esc(e.fact)}</p></div></div></div>`
  }

  function renderAll() {
    const keep = scroll.scrollTop
    scroll.innerHTML = `
      ${storeOk === false ? `<div class="banner"><span>Saved stars and progress didn't load${storeErr ? ` (${esc(storeErr)})` : ''}.</span><button data-act="retry">Retry</button></div>` : ''}
      <div class="top"><div class="logo"><i>118</i><b>Pt</b></div><div class="ttl"><h1>Elements</h1><div class="mut">${quiz ? 'Find-it quiz' : zoom ? 'Swipe sideways · tap' : 'Drag across the table'}</div></div>
        <button class="ib" data-act="search" aria-label="Search elements">${svg(IC.search, 20)}</button><button class="ib ${zoom ? 'on' : ''}" data-act="zoom" aria-label="${zoom ? 'Fit table' : 'Zoom table'}">${svg(zoom ? IC.zoomOut : IC.zoomIn, 19)}</button></div>
      <div class="seg" role="tablist">${MODES.map(([k, l]) => `<button class="chip ${mode === k && !quiz ? 'on' : ''}" data-mode="${k}" role="tab" aria-selected="${mode === k}">${l}</button>`).join('')}</div>
      <div class="card tcard">${zoom ? `<div class="zwrap"><div class="zgrid">${tableCells(true)}</div></div>` : `<div class="tbl">${tableCells(false)}</div>`}<div class="loupe"></div>
        <div class="thint mut"><span>${mode === 'year' ? 'Outlined = not yet discovered' : mode === 'state' ? 'Dimmed = no measured data' : mode === 'en' ? 'Gray = not measured' : 'Rows below: 57–71 · 89–103'}</span><span>${zoom ? '' : quiz ? 'Lift to answer' : 'Tap to open'}</span></div></div>
      <div data-ctl>${controlsHTML()}</div>
      ${quiz ? '' : eodCard() + progressCard() + favCard()}
      <div class="mut" style="font-size:11.5px;text-align:center;padding:4px 10px 0;line-height:1.4">Reference data built into the widget, no network needed. Brackets = mass of the most stable isotope.</div>`
    const ins = scroll.querySelector('.insp'); if (ins) ins.innerHTML = inspectorHTML()
    scroll.scrollTop = keep
    const seg = scroll.querySelector('.seg'), on = seg?.querySelector('.chip.on')
    if (seg && on) seg.scrollLeft = Math.max(0, on.offsetLeft + on.offsetWidth - seg.clientWidth + 12)
    bindTable()
  }

  // Update tile colors in place (slider moves) without rebuilding the DOM
  function recolor() {
    scroll.querySelectorAll('[data-z]').forEach((t) => {
      const e = byZ(Number(t.dataset.z))
      const big = !!t.closest('.zgrid')
      t.className = tileClass(e)
      t.setAttribute('style', `grid-row:${e.row};grid-column:${e.col};${tileVars(e)}`)
      if (big && !t.firstChild) t.innerHTML = `<i>${e.z}</i>${esc(e.sym)}<small>${esc(e.name)}</small>`
    })
    const ins = scroll.querySelector('.insp'); if (ins) ins.innerHTML = inspectorHTML()
  }
  function refreshControls() { const c = scroll.querySelector('[data-ctl]'); if (c) c.innerHTML = controlsHTML() }

  // ── Table interaction: scrub + loupe (fit) or tap (zoom) ──────────────────
  let scrub = null
  function setHot(z) {
    if (z === hot) return
    const prev = scroll.querySelector('.el.hot'); if (prev) prev.classList.remove('hot')
    hot = z
    if (z) { const t = scroll.querySelector(`[data-z="${z}"]`); if (t) t.classList.add('hot') }
    const ins = scroll.querySelector('.insp'); if (ins && !quiz) ins.innerHTML = inspectorHTML()
  }
  function showLoupe(z) {
    const lp = scroll.querySelector('.loupe'); if (!lp) return
    const t = z && scroll.querySelector(`.tbl [data-z="${z}"]`)
    if (!t || quiz) { lp.classList.remove('on'); return }
    const card = lp.parentElement.getBoundingClientRect(), r = t.getBoundingClientRect(), e = byZ(z)
    const x = Math.max(32, Math.min(card.width - 32, r.left - card.left + r.width / 2))
    const y = Math.max(70, r.top - card.top - 10)
    lp.setAttribute('style', `left:${x}px;top:${y}px;${tileVars(e)}`)
    lp.innerHTML = `<i>${e.z}</i><b>${esc(e.sym)}</b><span>${esc(e.name)}</span>`
    lp.classList.add('on')
  }
  const zAt = (x, y) => { const el = document.elementFromPoint(x, y)?.closest?.('[data-z]'); return el && scroll.contains(el) ? Number(el.dataset.z) : 0 }
  function bindTable() {
    const tbl = scroll.querySelector('.tbl')
    if (tbl) {
      tbl.addEventListener('pointerdown', (ev) => {
        if (ev.pointerType === 'mouse' && ev.button !== 0) return
        scrub = { id: ev.pointerId }
        try { tbl.setPointerCapture(ev.pointerId) } catch {}
        const z = zAt(ev.clientX, ev.clientY); setHot(z); showLoupe(z)
      })
      tbl.addEventListener('pointermove', (ev) => {
        if (scrub && scrub.id !== ev.pointerId) return
        if (!scrub && ev.pointerType !== 'mouse') return
        const z = zAt(ev.clientX, ev.clientY)
        if (z || scrub) { setHot(z); if (scrub) showLoupe(z) }
      })
      const end = (ev, fire) => {
        if (!scrub || scrub.id !== ev.pointerId) return
        scrub = null; showLoupe(0)
        const z = zAt(ev.clientX, ev.clientY)
        if (fire && z) act(z)
      }
      tbl.addEventListener('pointerup', (ev) => end(ev, true))
      tbl.addEventListener('pointercancel', (ev) => end(ev, false))
      // The sheet opens on pointerup; without this the tap's synthetic click lands on the
      // freshly opened scrim/sheet and closes it (or presses a button inside it).
      tbl.addEventListener('touchend', (ev) => { if (ev.cancelable) ev.preventDefault() }, { passive: false })
    }
    const zg = scroll.querySelector('.zgrid')
    if (zg) zg.addEventListener('click', (ev) => { const t = ev.target.closest('[data-z]'); if (t) { setHot(Number(t.dataset.z)); act(Number(t.dataset.z)) } })
  }
  function act(z) { if (quiz) answer(z); else openElement(z) }

  // ── Delegated UI events ───────────────────────────────────────────────────
  scroll.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-act],[data-mode],[data-cat],[data-temp],[data-year],[data-open]')
    if (!b || !scroll.contains(b)) return
    if (b.dataset.open) return openElement(Number(b.dataset.open))
    if (b.dataset.mode) { if (quiz) endQuiz(false); stopPlay(); mode = b.dataset.mode; save({ mode }); renderAll(); return }
    if (b.dataset.cat) { catFilter = catFilter === b.dataset.cat ? null : b.dataset.cat; save({ cat: catFilter }); recolor(); refreshControls(); return }
    if (b.dataset.temp && b.tagName === 'BUTTON') { tweenTemp(Number(b.dataset.temp)); return }
    if (b.dataset.year && b.tagName === 'BUTTON') { stopPlay(); setYear(Number(b.dataset.year), true); return }
    const a = b.dataset.act
    if (a === 'zoom') { zoom = !zoom; save({ zoom }); renderAll() }
    else if (a === 'search') openSearch()
    else if (a === 'quiz') startQuiz()
    else if (a === 'qend') endQuiz(true)
    else if (a === 'qskip') skipQuiz()
    else if (a === 'play') togglePlay()
    else if (a === 'retry') loadStore()
  })
  scroll.addEventListener('input', (ev) => {
    const r = ev.target.closest('[data-range]'); if (!r) return
    if (r.dataset.range === 'temp') { const s = Number(r.value) / 1000; setTemp(Math.round(6000 * s * s)) }
    else { stopPlay(); setYear(Number(r.value)) }
  })
  scroll.addEventListener('change', (ev) => { const r = ev.target.closest('[data-range]'); if (r) save(r.dataset.range === 'temp' ? { temp } : { year }) })

  function setTemp(T) {
    temp = T
    recolor()
    const q = (s) => scroll.querySelector(s)
    if (q('[data-temp]')) q('[data-temp]').textContent = `${NUM.format(temp)} K`
    if (q('[data-tempsub]')) q('[data-tempsub]').textContent = tempLine(temp)
    const counts = { solid: 0, liquid: 0, gas: 0, unknown: 0 }
    for (const e of EL) counts[phaseAt(e, temp)]++
    for (const p in counts) { const el = q(`[data-count="${p}"]`); if (el) el.textContent = counts[p] }
    scroll.querySelectorAll('.pz[data-temp]').forEach((b) => b.classList.toggle('on', Math.abs(temp - Number(b.dataset.temp)) < 2))
  }
  let tempTween = 0
  function tweenTemp(to) {
    clearInterval(tempTween)
    const from = temp, t0 = performance.now(), dur = reduced || ctx.paused ? 0 : 520
    const r = scroll.querySelector('[data-range="temp"]')
    const step = () => {
      const p = dur ? Math.min(1, (performance.now() - t0) / dur) : 1
      const k = 1 - Math.pow(1 - p, 3)
      setTemp(Math.round(from + (to - from) * k))
      if (r) r.value = Math.round(Math.sqrt(temp / 6000) * 1000)
      if (p >= 1) { clearInterval(tempTween); tempTween = 0; setTemp(to); save({ temp: to }) }
    }
    if (!dur) { step(); return }
    tempTween = setInterval(step, 30)
  }
  function setYear(y, persist) {
    year = Math.max(1600, Math.min(NOW_Y, Math.round(y)))
    recolor()
    const q = (s) => scroll.querySelector(s)
    if (q('.big[data-year]')) q('.big[data-year]').textContent = year >= NOW_Y ? 'Today' : String(year)
    if (q('[data-known]')) q('[data-known]').textContent = EL.filter(known).length
    const r = q('[data-range="year"]'); if (r && Number(r.value) !== year) r.value = year
    scroll.querySelectorAll('.pz[data-year]').forEach((b) => b.classList.toggle('on', Number(b.dataset.year) === year))
    const fr = q('[data-fresh]')
    if (fr) {
      const fresh = EL.filter((e) => e.year > 0 && e.year <= year && e.year >= year - 12).sort((a, b) => b.year - a.year).slice(0, 3)
      fr.textContent = fresh.length ? 'New: ' + fresh.map((e) => `${e.name} (${e.year})`).join(', ') : (year === 1869 ? 'Mendeleev left gaps for elements nobody had found yet — and predicted their properties.' : 'Outlined squares are still undiscovered.')
    }
    if (persist) save({ year })
  }
  function togglePlay() {
    if (playTimer) { stopPlay(); return }
    if (year >= NOW_Y) setYear(1600)
    // Position derives from elapsed time (not a per-tick counter), so a throttled or late
    // interval never slows the replay: ~86 yr/s before 1750, ~29 yr/s after.
    const y0 = year, t0 = performance.now(), FAST = 6 / 70, SLOW = 2 / 70
    const fastMs = y0 < 1750 ? (1750 - y0) / FAST : 0
    playTimer = setInterval(() => {
      const dt = performance.now() - t0
      setYear(dt <= fastMs ? y0 + dt * FAST : Math.max(y0, 1750) + (dt - fastMs) * SLOW)
      if (year >= NOW_Y) stopPlay()
    }, 50)
    const b = scroll.querySelector('[data-act="play"]'); if (b) { b.classList.add('on'); b.innerHTML = svg(IC.pause, 18) }
  }
  function stopPlay() {
    if (!playTimer) return
    clearInterval(playTimer); playTimer = 0
    const b = scroll.querySelector('[data-act="play"]'); if (b) { b.classList.remove('on'); b.innerHTML = svg(IC.play, 18) }
    save({ year })
  }

  // ── Quiz ──────────────────────────────────────────────────────────────────
  function pickTarget(prev) {
    const recent = quiz?.recent || []
    let z
    do { z = 1 + Math.floor(Math.random() * 118) } while (z === prev || recent.includes(z))
    return z
  }
  function startQuiz() {
    stopPlay(); closeLayer()
    quiz = { target: 0, streak: 0, lock: false, recent: [], msg: '', msgK: '' }
    quiz.target = pickTarget(0)
    hot = 0
    if (mode !== 'cat') { mode = 'cat'; save({ mode }) }
    catFilter = null
    renderAll()
    scroll.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
  }
  function endQuiz(rerender) { quiz = null; hot = 0; if (rerender) renderAll() }
  function flashTile(z, cls) { const t = scroll.querySelector(`[data-z="${z}"]`); if (!t) return; t.classList.remove(cls); void t.offsetWidth; t.classList.add(cls); later(() => t.classList.remove(cls), 2100) }
  function nextQuestion() {
    if (!quiz) return
    quiz.recent = [...quiz.recent, quiz.target].slice(-20)
    quiz.target = pickTarget(quiz.target); quiz.lock = false
    setHot(0)
    const ins = scroll.querySelector('.insp'); if (ins) ins.innerHTML = inspectorHTML()
    refreshControls()
  }
  function answer(z) {
    if (!quiz || quiz.lock) return
    setHot(0)
    const t = byZ(quiz.target)
    quizRec.played++
    if (z === quiz.target) {
      quiz.streak++; quizRec.correct++
      const newBest = quiz.streak > quizRec.best
      if (newBest) quizRec.best = quiz.streak
      quiz.msg = newBest && quiz.streak > 1 ? `Yes! New best streak: ${quiz.streak}` : quiz.streak % 5 === 0 ? `${quiz.streak} in a row! ${t.name} is number ${t.z}.` : `Yes — ${t.name}, ${t.sym}, number ${t.z}.`
      quiz.msgK = 'good'
      flashTile(z, 'ok')
      if (quiz.streak % 5 === 0) burst()
      quiz.lock = true
      refreshControls()
      const s = scroll.querySelector('[data-streak]'); if (s) s.classList.add('pop')
      later(nextQuestion, reduced ? 450 : 750)
    } else {
      const w = byZ(z)
      quiz.msg = `That's ${w.name}. ${t.name} is the glowing square.`
      quiz.msgK = 'bad'
      quiz.streak = 0
      flashTile(z, 'bad'); flashTile(quiz.target, 'ans')
      quiz.lock = true
      refreshControls()
      later(nextQuestion, 1900)
    }
    markSeen(quiz.target)
    saveQuiz()
  }
  function skipQuiz() {
    if (!quiz || quiz.lock) return
    const t = byZ(quiz.target)
    quiz.msg = `${t.name} is in period ${t.period}${t.group ? `, group ${t.group}` : ''}.`; quiz.msgK = ''
    quiz.streak = 0; quiz.lock = true
    flashTile(quiz.target, 'ans'); refreshControls()
    later(nextQuestion, 1900)
  }

  // ── Store (favorites, seen, quiz) ─────────────────────────────────────────
  let seenT = 0, quizT = 0
  // 'seen' and 'quiz' are whole-record writes: never write them until the saved copy has
  // loaded (storeOk === true), or a failed load would overwrite real progress with an empty
  // set. Until then changes stay pending and are merged + flushed after the next good load.
  let seenDirty = false, quizDirty = false
  const putSeen = () => ctx.store.put('seen', { z: [...seen].sort((a, b) => a - b) })
  const putQuiz = () => ctx.store.put('quiz', { ...quizRec })
  function markSeen(z) {
    if (seen.has(z)) return
    seen.add(z); seenDirty = true
    clearTimeout(seenT); seenT = 0
    if (storeOk !== true) return
    seenT = setTimeout(() => { seenT = 0; seenDirty = false; putSeen().catch(() => { seenDirty = true; toast("Couldn't save progress") }) }, 600)
  }
  function saveQuiz() {
    quizDirty = true
    clearTimeout(quizT); quizT = 0
    if (storeOk !== true) return
    quizT = setTimeout(() => { quizT = 0; quizDirty = false; putQuiz().catch(() => { quizDirty = true; toast("Couldn't save quiz stats") }) }, 500)
  }
  function flushSaves() {
    clearTimeout(seenT); clearTimeout(quizT); seenT = quizT = 0
    if (storeOk !== true) return
    if (seenDirty) { seenDirty = false; putSeen().catch(() => { seenDirty = true }) }
    if (quizDirty) { quizDirty = false; putQuiz().catch(() => { quizDirty = true }) }
  }
  async function toggleFav(z) {
    const on = !favs.has(z)
    if (on) favs.add(z); else favs.delete(z)
    try {
      if (on) await ctx.store.put(`fav:${z}`, { z, at: Date.now() })
      else await ctx.store.delete(`fav:${z}`)
      toast(on ? `${byZ(z).name} starred` : 'Removed from starred')
    } catch (e) {
      if (on) favs.delete(z); else favs.add(z)
      toast("Couldn't save — try again")
    }
    return favs.has(z)
  }
  async function loadStore() {
    storeOk = null; storeErr = ''
    if (!quiz) renderAll()
    try {
      const rows = await ctx.store.list()
      const f = new Set(); let s = null; let q = null
      for (const r of rows || []) {
        if (typeof r?.key !== 'string') continue
        if (r.key.startsWith('fav:')) { const z = Number(r.key.slice(4)); if (z >= 1 && z <= 118 && r.value) f.add(z) }
        else if (r.key === 'seen' && Array.isArray(r.value?.z)) s = r.value.z
        else if (r.key === 'quiz' && r.value) q = r.value
      }
      if (!alive) return
      favs = f
      if (s) for (const z of s) if (z >= 1 && z <= 118) seen.add(z)
      // Local quiz counts here are only answers given before any successful load: add them.
      if (q) quizRec = { best: Math.max(quizRec.best, q.best | 0), played: (q.played | 0) + quizRec.played, correct: (q.correct | 0) + quizRec.correct }
      if (s && seenDirty && s.length >= seen.size) seenDirty = false
      storeOk = true
      flushSaves()
    } catch (e) {
      if (!alive) return
      storeOk = false; storeErr = String(e?.message || e || '').slice(0, 60)
    }
    if (!quiz) renderAll()
  }

  // ── Sheets ────────────────────────────────────────────────────────────────
  let layer = null
  function closeLayer() {
    if (!layer) return
    const l = layer; layer = null
    l.classList.remove('open')
    if (l.dataset.kind === 'el' && !quiz) { hot = 0; renderAll() }
    later(() => l.remove(), reduced ? 0 : 320)
  }
  function openLayer(html, onMount) {
    if (layer) { layer.remove(); layer = null }
    const l = document.createElement('div')
    l.className = 'layer'
    l.innerHTML = `<div class="scrim"></div><div class="sheet" role="dialog" aria-modal="true"><div class="grab"><span></span></div><div class="sbody">${html}</div></div>`
    app.appendChild(l); layer = l
    // Swallow the click that may trail the gesture which opened this layer (mouse pointerup).
    const openedAt = performance.now()
    l.addEventListener('click', (ev) => { if (performance.now() - openedAt < 350) { ev.stopPropagation(); ev.preventDefault() } }, true)
    const sheet = l.querySelector('.sheet')
    l.querySelector('.scrim').addEventListener('click', closeLayer)
    // swipe down to dismiss (from the grab handle, or anywhere while scrolled to top)
    let sy = 0, dy = 0, drag = false
    sheet.addEventListener('touchstart', (ev) => { if (sheet.scrollTop > 0 && !ev.target.closest('.grab')) return; sy = ev.touches[0].clientY; dy = 0; drag = true }, { passive: true })
    sheet.addEventListener('touchmove', (ev) => {
      if (!drag) return
      dy = ev.touches[0].clientY - sy
      if (dy < -6 && !sheet.classList.contains('drag')) { drag = false; return } // an upward swipe scrolls the sheet
      if (dy > 0) { sheet.classList.add('drag'); sheet.style.transform = `translateY(${dy}px)`; if (ev.cancelable) ev.preventDefault() }
    }, { passive: false })
    sheet.addEventListener('touchend', () => {
      if (!drag) return
      drag = false; sheet.classList.remove('drag'); sheet.style.transform = ''
      if (dy > 110) closeLayer()
    })
    onMount?.(l.querySelector('.sbody'), sheet)
    void l.offsetWidth
    l.classList.add('open')
    return l
  }

  function elementHTML(e) {
    const st = phaseAt(e, 298.15)
    const props = [
      ['Atomic mass', `${fmtMass(e)} u`, e.wholeMass ? 'Most stable isotope' : 'Standard weight'],
      ['Electronegativity', e.en == null ? '—' : e.en.toFixed(2), e.en == null ? 'Not measured' : 'Pauling scale'],
      e.z === 2 ? ['Melting point', 'None at 1 atm', 'Freezes only above 25 atm']
        : ['Melting point', e.mp == null ? '—' : `${NUM.format(e.mp)} K`, e.mp == null ? 'Unknown' : (e.mp === e.bp ? 'Sublimes · ' : '') + tempLine(e.mp)],
      ['Boiling point', e.bp == null ? '—' : `${NUM.format(e.bp)} K`, e.bp == null ? 'Unknown' : tempLine(e.bp)],
      ['Density', densTxt(e), e.dens == null ? 'Unknown' : (e.bp != null && e.bp < 273.15 ? 'As a gas, 0 °C' : 'Near room temp.')],
      ['At 25 °C', PHASE[st].label, st === 'unknown' ? 'Too short-lived to test' : 'Standard pressure'],
      ['Position', e.group ? `Group ${e.group}` : `Period ${e.period}`, e.group ? `Period ${e.period} · ${e.block}-block` : `${e.block}-block · no group`],
      ['Discovered', yearTxt(e), e.year === 0 ? 'Ancient times' : `${NUM.format(new Date().getFullYear() - e.year)} years ago`]
    ]
    const prev = byZ(e.z === 1 ? 118 : e.z - 1), next = byZ(e.z === 118 ? 1 : e.z + 1)
    return `<div class="shead" style="${catVars(e.cat)}"><div class="stile"><i>${e.z}</i><b>${esc(e.sym)}</b><small>${fmtMass(e)}</small></div>
        <div class="sname"><h3>${esc(e.name)}</h3><div class="pill"><i></i>${CATS[e.cat].label}${e.predicted ? ' (predicted)' : ''}</div>
          <div class="badges">${e.radio ? '<span class="badge rad">RADIOACTIVE</span>' : ''}${e.synth ? '<span class="badge">SYNTHETIC</span>' : ''}<span class="badge">${e.block.toUpperCase()}-BLOCK</span></div></div>
        <button class="star ${favs.has(e.z) ? 'on' : ''}" data-star="${e.z}" aria-label="${favs.has(e.z) ? 'Unstar' : 'Star'} ${esc(e.name)}">${svg(IC.star, 22)}</button></div>
      <div class="atom">${bohr(e, 132)}<div class="cf"><div class="k mut">Electron configuration</div><div class="cfg">${e.conf.html}</div><div class="k mut">Electrons per shell</div><div class="sh">${e.shells.join(' · ')}</div></div></div>
      <div class="props">${props.map(([k, v, s]) => `<div class="prop"><span class="mut">${k}</span><b>${esc(v)}</b><small class="mut">${esc(s)}</small></div>`).join('')}</div>
      <p class="sfact" style="--sw:${CATS[e.cat].c}">${esc(e.fact)}</p>
      <div class="snav"><button data-go="${prev.z}">${svg(IC.left, 18)}<span><small>${prev.z}</small>${esc(prev.name)}</span></button><button class="nx" data-go="${next.z}"><span><small>${next.z}</small>${esc(next.name)}</span>${svg(IC.right, 18)}</button></div>`
  }
  function openElement(z) {
    const e = byZ(z); if (!e) return
    setHot(z)
    markSeen(z)
    const fill = (body, sheet) => {
      body.innerHTML = elementHTML(byZ(z))
      if (sheet) sheet.scrollTop = 0
    }
    if (layer && layer.dataset.kind === 'el') { fill(layer.querySelector('.sbody'), layer.querySelector('.sheet')); layer.dataset.z = z; return }
    const l = openLayer('', (body) => {
      fill(body)
      body.addEventListener('click', async (ev) => {
        const go = ev.target.closest('[data-go]'); if (go) { openElement(Number(go.dataset.go)); return }
        const st = ev.target.closest('[data-star]')
        if (st) {
          const zz = Number(st.dataset.star)
          const on = await toggleFav(zz)
          st.classList.toggle('on', on); st.classList.remove('burst'); void st.offsetWidth; if (on) st.classList.add('burst')
          if (!quiz) renderAll()
        }
      })
    })
    l.dataset.kind = 'el'; l.dataset.z = z
  }
  function openSearch() {
    const l = openLayer(`<div class="srch"><input type="search" inputmode="search" enterkeyhint="search" autocomplete="off" placeholder="Name, symbol or number" aria-label="Search elements"></div><div class="res"></div>`, (body) => {
      const inp = body.querySelector('input'), res = body.querySelector('.res')
      const draw = () => {
        const q = inp.value.trim().toLowerCase()
        let list
        if (!q) list = [...new Set([...favs, eodZ, 79, 6, 26, 8, 92])].map(byZ).filter(Boolean).slice(0, 8)
        else if (/^\d+$/.test(q)) list = EL.filter((e) => String(e.z).startsWith(q)).slice(0, 12)
        else list = EL.map((e) => {
          const nm = e.name.toLowerCase(), sy = e.sym.toLowerCase()
          const s = sy === q ? 0 : nm.startsWith(q) ? 1 : sy.startsWith(q) ? 2 : nm.includes(q) ? 3 : -1
          return [s, e]
        }).filter((x) => x[0] >= 0).sort((a, b) => a[0] - b[0] || a[1].z - b[1].z).map((x) => x[1]).slice(0, 12)
        res.innerHTML = (q ? '' : '<div class="mut" style="font-size:12.5px;font-weight:700;padding:2px 6px 6px">Suggestions</div>') +
          (list.length ? list.map((e) => `<button class="rr" data-pick="${e.z}"><span class="mt" style="${catVars(e.cat)}">${esc(e.sym)}</span><span class="nm">${esc(e.name)}<small>${CATS[e.cat].label}</small></span><span class="zz">${e.z}</span></button>`).join('')
            : `<div class="empty mut" style="padding:14px 6px">No element matches “${esc(inp.value)}”.</div>`)
      }
      inp.addEventListener('input', draw)
      res.addEventListener('click', (ev) => { const b = ev.target.closest('[data-pick]'); if (b) { const z = Number(b.dataset.pick); layer?.remove(); layer = null; openElement(z) } })
      draw()
      later(() => { try { inp.focus({ preventScroll: true }) } catch {} }, 360)
    })
    l.dataset.kind = 'search'
  }

  // ── Timers, confetti (single rAF loop, idle otherwise) ────────────────────
  let alive = true
  const timers = new Set()
  function later(fn, ms) { const t = setTimeout(() => { timers.delete(t); if (alive) fn() }, ms); timers.add(t); return t }
  let raf = 0, conf = null
  function burst() {
    if (reduced || ctx.paused) return
    let cv = app.querySelector('.confetti')
    if (!cv) { cv = document.createElement('canvas'); cv.className = 'confetti'; app.appendChild(cv) }
    const w = app.clientWidth, h = app.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1)
    cv.width = w * dpr; cv.height = h * dpr; cv.style.width = w + 'px'; cv.style.height = h + 'px'
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const cols = Object.values(CATS).map((c) => c.c)
    const parts = Array.from({ length: 90 }, () => ({ x: w / 2, y: h * 0.32, vx: (Math.random() - 0.5) * 9, vy: -Math.random() * 9 - 3, r: 3 + Math.random() * 4, c: cols[(Math.random() * cols.length) | 0], a: Math.random() * 6, va: (Math.random() - 0.5) * 0.3, sq: Math.random() < 0.5 }))
    conf = { cv, g, w, h, parts, t0: performance.now() }
    if (!raf) raf = requestAnimationFrame(loop)
  }
  function drawConfetti(now) {
    const { g, w, h, parts, t0 } = conf
    const life = (now - t0) / 1600
    g.clearRect(0, 0, w, h)
    g.globalAlpha = Math.max(0, 1 - life * life)
    for (const p of parts) {
      p.vy += 0.28; p.vx *= 0.99; p.x += p.vx; p.y += p.vy; p.a += p.va
      g.fillStyle = p.c; g.save(); g.translate(p.x, p.y); g.rotate(p.a)
      if (p.sq) g.fillRect(-p.r, -p.r * 0.6, p.r * 2, p.r * 1.2); else { g.beginPath(); g.arc(0, 0, p.r * 0.8, 0, 6.283); g.fill() }
      g.restore()
    }
    if (life >= 1) { g.clearRect(0, 0, w, h); conf.cv.remove(); conf = null }
  }
  function loop(now) {
    if (conf) drawConfetti(now)
    raf = conf && !ctx.paused && alive ? requestAnimationFrame(loop) : 0
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  const unTheme = ctx.onThemeChange?.(() => { applyTheme(); renderAll(); if (layer?.dataset.kind === 'el') openElement(Number(layer.dataset.z)) })
  const unPause = ctx.onPause?.(() => {
    stopPlay(); flushSaves()
    if (tempTween) { clearInterval(tempTween); tempTween = 0; save({ temp }) }
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    if (conf) { conf.cv.remove(); conf = null }
    app.dataset.paused = '1' // parks the CSS-spun Bohr electrons too
  })
  const unResume = ctx.onResume?.(() => { delete app.dataset.paused })
  if (ctx.paused) app.dataset.paused = '1'
  const onKey = (ev) => {
    if (ev.key === 'Escape' && layer) closeLayer()
    else if (layer?.dataset.kind === 'el' && (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft')) {
      const z = Number(layer.dataset.z); openElement(ev.key === 'ArrowRight' ? (z === 118 ? 1 : z + 1) : (z === 1 ? 118 : z - 1))
    }
  }
  window.addEventListener('keydown', onKey)
  ctx.onCleanup(() => {
    alive = false
    flushSaves()
    for (const t of timers) clearTimeout(t)
    timers.clear()
    clearInterval(playTimer); clearInterval(tempTween); clearTimeout(toastT)
    if (raf) cancelAnimationFrame(raf)
    window.removeEventListener('keydown', onKey)
    try { unTheme?.() } catch {}
    try { unPause?.() } catch {}
    try { unResume?.() } catch {}
    root.innerHTML = ''
  })

  renderAll()
  await loadStore()
}
