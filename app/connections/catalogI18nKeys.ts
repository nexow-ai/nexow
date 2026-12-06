// i18n keys for the connections catalogue's facet labels and tooltip descriptions
// (re-exported by connectionCatalog.ts).
import type { Capability } from './connectionCatalog'

/** i18n keys for facet tooltip descriptions in the connections catalog UI. */
export function capabilityDescriptionKey(cap: Capability): string {
  return `connections.catalog.descriptions.capabilities.${cap}`
}

export function capabilityLabelKey(cap: Capability): string {
  return `connections.catalog.capabilities.${cap}`
}

export function assetClassDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.assetClasses.${id}`
}

export function instrumentTypeDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.instrumentTypes.${id}`
}

export function venueTypeDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.venueTypes.${id}`
}

export function venueTypeLabelKey(id: string): string {
  return `connections.catalog.venueTypes.${id}`
}

export function connectivityLabelKey(id: string): string {
  return `connections.catalog.connectivityTypes.${id}`
}

export function connectivityDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.connectivity.${id}`
}

export function regionLabelKey(id: string): string {
  return `connections.catalog.regions.${id}`
}

export function regionDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.regions.${id}`
}

export function chainLabelKey(id: string): string {
  return `connections.catalog.chains.${id}`
}

export function chainDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.chains.${id}`
}

export function walletTypeLabelKey(id: string): string {
  return `connections.catalog.walletTypes.${id}`
}

export function walletTypeDescriptionKey(id: string): string {
  return `connections.catalog.descriptions.walletTypes.${id}`
}
