// A glyph for a widget from the words of its title — the web twin of the
// phone's generated icon (nexow-mobile lib/src/features/widgets/widgets/
// widget_icon.dart `widgetGlyph`, same table, same order). Shown where a
// widget has neither an icon of its own nor a captured preview, so "Météo"
// reads as weather and "Daily Pilates" as a workout instead of a generic box.
//
// Words in English, French and Spanish. Titles are folded for accents and
// case; a keyword of four letters or more also matches the start of a word
// ("entrain" → "entraînement"), a shorter one only a whole word, so "de"
// never lights up "deals". The first row that matches wins: specific first.
//
// Every name is written out as a literal `i-lucide-…` so Nuxt Icon's scanner
// bundles it.

/** Lower case, accents off; letters, digits, `&` and `-` kept, the rest a space. */
function foldTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .replace(/[^a-z0-9&-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const GLYPHS: readonly [readonly string[], string][] = [
  [['order book', 'orderbook', 'depth'], 'i-lucide-chart-column-stacked'],
  [['heatmap', 'heat map'], 'i-lucide-grid-3x3'],
  [['candle', 'ohlc', 'bougie'], 'i-lucide-chart-candlestick'],
  [['bitcoin', 'btc', 'crypto', 'eth', 'blockchain', 'block'], 'i-lucide-bitcoin'],
  [['portfolio', 'portefeuille', 'balance', 'pnl', 'p&l', 'position', 'wallet'], 'i-lucide-wallet'],
  [['eurusd', 'forex', 'fx', 'trading', 'trade', 'bourse', 'stock', 'action'], 'i-lucide-chart-candlestick'],
  [['budget', 'depense', 'expense', 'gasto', 'compta', 'accounting'], 'i-lucide-piggy-bank'],
  [['invoice', 'facture', 'factura', 'receipt', 'recu'], 'i-lucide-receipt'],
  [['salary', 'salaire', 'money', 'argent', 'dinero', 'cash', 'chf', 'eur', 'usd'], 'i-lucide-banknote'],
  [['deal', 'promo', 'offre', 'offer', 'sale', 'solde', 'qoqa', 'shop', 'achat'], 'i-lucide-tag'],
  [['grocery', 'courses', 'shopping', 'compra'], 'i-lucide-shopping-cart'],
  [['pilates', 'yoga', 'stretch', 'etirement', 'meditat', 'breath', 'respir'], 'i-lucide-heart-pulse'],
  [['workout', 'entrain', 'training', 'gym', 'fitness', 'muscu', 'exercise', 'exercice', 'push up', 'pushup'], 'i-lucide-dumbbell'],
  [['run', 'course a pied', 'jogging', 'trail', 'marathon', 'correr', 'step'], 'i-lucide-footprints'],
  [['bike', 'velo', 'cycling', 'cyclisme', 'bici', 'strava'], 'i-lucide-bike'],
  [['swim', 'natation', 'nadar'], 'i-lucide-waves'],
  [['ski', 'snow', 'neige', 'mountain', 'montagne', 'leysin', 'hike', 'rando'], 'i-lucide-mountain'],
  [['water', 'eau', 'agua', 'hydrat', 'drink'], 'i-lucide-glass-water'],
  [['sleep', 'sommeil', 'dormir', 'nap', 'sieste'], 'i-lucide-bed'],
  [['calorie', 'nutrition', 'diet', 'regime', 'meal', 'repas', 'recipe', 'recette', 'receta', 'food', 'cuisine'], 'i-lucide-utensils'],
  [['coffee', 'cafe'], 'i-lucide-coffee'],
  [['weight', 'poids', 'peso'], 'i-lucide-scale'],
  [['medic', 'pill', 'pilule', 'sante', 'health', 'salud', 'doctor', 'medecin'], 'i-lucide-pill'],
  [['mood', 'humeur', 'animo', 'gratitude', 'happy'], 'i-lucide-smile'],
  [['countdown', 'compte a rebours', 'cuenta atras', 'j-'], 'i-lucide-hourglass'],
  [['timer', 'minuteur', 'chrono', 'stopwatch', 'pomodoro', 'temporizador'], 'i-lucide-timer'],
  [['alarm', 'reveil', 'alarma'], 'i-lucide-alarm-clock'],
  [['clock', 'horloge', 'reloj', 'time zone', 'timezone', 'heure'], 'i-lucide-clock'],
  [['planner', 'planning', 'agenda', 'plan', 'day', 'journee', 'week', 'semaine'], 'i-lucide-calendar-days'],
  [['calendar', 'calendrier', 'calendario', 'earnings', 'event', 'evenement', 'schedule', 'rendez'], 'i-lucide-calendar'],
  [['habit', 'habitude', 'habito', 'streak', 'serie', 'dots', 'year in'], 'i-lucide-target'],
  [['todo', 'to do', 'task', 'tache', 'tarea', 'checklist', 'sprint', 'kanban', 'projet', 'project'], 'i-lucide-list-checks'],
  [['note', 'journal', 'diary', 'carnet', 'memo', 'idea', 'idee'], 'i-lucide-notebook-pen'],
  [['flashcard', 'vocab', 'learn', 'apprend', 'aprend', 'french', 'english', 'spanish', 'langue', 'language', 'idioma'], 'i-lucide-languages'],
  [['book', 'livre', 'libro', 'read', 'lecture'], 'i-lucide-book-open'],
  [['quiz', 'study', 'etude', 'school', 'ecole', 'cours', 'course', 'exam'], 'i-lucide-graduation-cap'],
  [['quote', 'citation', 'cita', 'fact', 'fait', 'dato', 'panda'], 'i-lucide-quote'],
  [['music', 'musique', 'musica', 'song', 'playlist', 'spotify'], 'i-lucide-music'],
  [['podcast', 'radio'], 'i-lucide-headphones'],
  [['movie', 'film', 'cine', 'serie tv', 'netflix'], 'i-lucide-film'],
  [['dice', 'dado', 'random', 'hasard'], 'i-lucide-dices'],
  [['dart', 'flechette', 'target', 'cible'], 'i-lucide-target'],
  [['leaderboard', 'classement', 'score', 'tournament', 'tournoi', 'champion', 'trophy'], 'i-lucide-trophy'],
  [['game', 'jeu', 'juego', 'play', 'arcade', 'puzzle', 'tetris', 'snake'], 'i-lucide-gamepad-2'],
  [['color', 'couleur', 'palette', 'draw', 'dessin', 'paint'], 'i-lucide-palette'],
  [['photo', 'image', 'camera', 'gallery', 'galerie'], 'i-lucide-camera'],
  [['air quality', 'qualite de l air', 'pollution', 'aqi'], 'i-lucide-wind'],
  [['weather', 'meteo', 'forecast', 'prevision', 'clima', 'tiempo'], 'i-lucide-cloud-sun'],
  [['rain', 'pluie', 'lluvia'], 'i-lucide-cloud-rain'],
  [['temperature', 'thermo'], 'i-lucide-thermometer'],
  [['map', 'carte', 'mapa', 'world', 'monde', 'country', 'pays', 'geo'], 'i-lucide-globe'],
  [['travel', 'voyage', 'viaje', 'flight', 'vol', 'trip'], 'i-lucide-plane'],
  [['train', 'cff', 'sbb', 'transport', 'bus', 'metro', 'tram'], 'i-lucide-train'],
  [['car', 'voiture', 'coche', 'parking', 'fuel', 'essence'], 'i-lucide-car'],
  [['home', 'maison', 'casa', 'house', 'smart home'], 'i-lucide-house'],
  [['plant', 'plante', 'garden', 'jardin', 'arrosage'], 'i-lucide-sprout'],
  [['dog', 'chien', 'perro', 'cat', 'gato', 'pet', 'animal'], 'i-lucide-dog'],
  [['baby', 'bebe', 'enfant', 'kid'], 'i-lucide-baby'],
  [['birthday', 'anniversaire', 'cumple', 'party', 'fete'], 'i-lucide-cake'],
  [['gift', 'cadeau', 'regalo'], 'i-lucide-gift'],
  [['news', 'actu', 'noticia', 'headline', 'feed', 'rss'], 'i-lucide-newspaper'],
  [['alert', 'alerte', 'signal', 'notif', 'automation', 'bot'], 'i-lucide-bell'],
  [['mail', 'email', 'inbox', 'courrier', 'correo'], 'i-lucide-mail'],
  [['message', 'chat', 'whatsapp', 'sms'], 'i-lucide-message-circle'],
  [['team', 'equipe', 'equipo', 'community', 'communaute', 'contact', 'crm', 'client'], 'i-lucide-users'],
  [['code', 'dev', 'github', 'deploy', 'api', 'server', 'serveur'], 'i-lucide-code'],
  [['calcul', 'calculator', 'calculatrice', 'convert'], 'i-lucide-calculator'],
  [['ticker', 'price', 'prix', 'precio', 'tape'], 'i-lucide-trending-up'],
  [['rsi', 'macd', 'indicator', 'indicateur', 'volatility'], 'i-lucide-activity'],
  [['table', 'tableau', 'screener', 'watchlist', 'list', 'liste', 'ranking', 'top'], 'i-lucide-table-2'],
  [['cpi', 'gdp', 'pib', 'inflation', 'macro', 'rate', 'taux', 'yield', 'bar chart', 'stat'], 'i-lucide-chart-column'],
  [['chart', 'graph', 'graphique', 'grafico', 'trend', 'tendance', 'line', 'dashboard'], 'i-lucide-chart-line'],
]

/** The `i-lucide-…` glyph [title] suggests, or null when nothing in it does. */
export function widgetGlyph(title: string): string | null {
  const folded = foldTitle(title)
  if (!folded) return null
  const padded = ` ${folded} `
  const words = folded.split(' ')
  for (const [keywords, icon] of GLYPHS) {
    for (const k of keywords) {
      const hit = k.includes(' ') || k.endsWith('-')
        ? padded.includes(` ${k}`)
        : k.length >= 4
          ? words.some((w) => w.startsWith(k))
          : words.includes(k)
      if (hit) return icon
    }
  }
  return null
}
