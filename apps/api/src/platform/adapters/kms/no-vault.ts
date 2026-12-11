/** For tests that build a KMS where the vault's settings must never be read: reading them is a failure. */
export function noVault(): never {
  throw new Error("The vault settings were read where they must not be");
}
