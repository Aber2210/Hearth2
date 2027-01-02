// Physical privacy switch HAL (F12-06): a cared-for person's switch latches privacy pause without the network.
// Real GPIO/evdev adapters wrap this latch; tests and the simulator drive `createPrivacySwitch` directly.

export interface PrivacySwitch {
  readonly engaged: boolean;
  /** Listen for latch changes; the hub uses this to pause/resume immediately. */
  subscribe(listener: (engaged: boolean) => void): () => void;
}

export interface LatchingPrivacySwitch extends PrivacySwitch {
  /** One press engages privacy pause; it stays engaged until `release`. */
  engage(): void;
  release(): void;
}

/** Only the latch can be dialled from the product; a hardware adapter reports state and has no `engage`. */
export const isLatchingSwitch = (sw: PrivacySwitch): sw is LatchingPrivacySwitch =>
  typeof (sw as Partial<LatchingPrivacySwitch>).engage === 'function'
  && typeof (sw as Partial<LatchingPrivacySwitch>).release === 'function';

export function createPrivacySwitch(initial = false): LatchingPrivacySwitch {
  let engaged = initial;
  const listeners = new Set<(engaged: boolean) => void>();
  const set = (next: boolean): void => {
    if (engaged === next) return;
    engaged = next;
    for (const listener of [...listeners]) listener(engaged);
  };
  return {
    get engaged() {
      return engaged;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    engage() {
      set(true);
    },
    release() {
      set(false);
    },
  };
}
