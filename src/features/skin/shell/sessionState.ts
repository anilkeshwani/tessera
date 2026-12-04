/**
 * Whether a vault has been open in this page session. The console start screen reads it to tell a
 * screen reached at launch from one reached through "Switch vault".
 */
let vaultOpened = false;

export const markVaultOpened = (): void => {
  vaultOpened = true;
};

export const vaultWasOpened = (): boolean => vaultOpened;

/** For tests: forgets that a vault was open. */
export const resetSessionState = (): void => {
  vaultOpened = false;
};
