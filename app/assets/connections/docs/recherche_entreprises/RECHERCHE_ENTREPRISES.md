# Annuaire des Entreprises

Official French company register (SIREN, directors, activity). Official API of annuaire-entreprises.data.gouv.fr.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search French companies.

```
GET https://recherche-entreprises.api.gouv.fr/search?q={query}&per_page=10
```

- `query` (required) — Search text. e.g. `Decathlon`

```js
const res = await ctx.data.http({ url: `https://recherche-entreprises.api.gouv.fr/search?q=${encodeURIComponent('Decathlon')}&per_page=10`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "results": [
  {
   "siren": "306138900",
   "siren_conserve": null,
   "nom_complet": "DECATHLON",
   "nom_raison_sociale": "DECATHLON",
   "sigle": null,
   "nombre_etablissements": 385,
   "nombre_etablissements_ouverts": 46,
   "siege": {
    "a_opco": "…",
    "activite_principale": "…",
    "activite_principale_naf25": "…",
    "activite_principale_registre_metier": "…",
    "annee_tranche_effectif_salarie": "…",
    "adresse": "…",
    "caractere_employeur": "…",
    "cedex": "…",
    "code_pays_etranger": "…",
    "code_postal": "…",
    "commune": "…",
    "complement_adresse": "…",
    "coordonnees": "…",
    "date_creation": "…"
   },
   "activite_principale": "68.20B",
   "activite_principale_naf25": "68.20H",
   "categorie_entreprise": "GE",
   "caractere_employeur": null,
   "annee_categorie_entreprise": "2024",
   "date_creation": "1977-01-01"
  }
 ],
 "total_results": 
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
