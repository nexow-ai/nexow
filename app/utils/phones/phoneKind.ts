// Which kind of phone a row is. A phone is always a cloud Android device; a real
// number is optional (the create form's "Android device only" choice, 0182). The
// marker is the absence of a country — a numberless row has none, and the
// database refuses a number on a row without one — so there is no second flag
// that could disagree with it.
//
// Pure + DOM-free: the step function, the routes and the components all read it.

export function phoneHasNumber(row: { country_code?: string | null } | null | undefined): boolean {
  return !!row?.country_code
}
