// Consent before a plan is adopted (F12-05, F16-09 / WU-279, D8 updated in WU-285): a plan that uses sensors needing
// informed consent (intrusion or covertness ≥ 4) is adopted only after the user confirms the cared-for person agreed.
// Offline adoption uses the in-panel confirmation below and records the grant in localPlanConsent.ts before adopting.
import { getTech, TECHS } from '@hearth/catalog';
import { sensitiveTechIds } from '@hearth/spec';

const PROFILES = TECHS.map((tech) => ({ id: tech.id, intrusion: tech.privacy.intrusion, covertness: tech.privacy.covertness }));

export interface SensitiveTech {
  id: string;
  name: string;
  intrusion: number;
  covertness: number;
}

/** The technologies of this plan that need informed consent, with their privacy levels. An unknown id fails closed. */
export function sensitiveTechsOf(plan: { placements: ReadonlyArray<{ techId: string }> }): SensitiveTech[] {
  return sensitiveTechIds(plan.placements, PROFILES).map((id) => {
    const tech = getTech(id);
    return tech
      ? { id, name: tech.name, intrusion: tech.privacy.intrusion, covertness: tech.privacy.covertness }
      : { id, name: `${id}（目录未收录）`, intrusion: 0, covertness: 0 };
  });
}

/** D8 in-panel gate (ADR-035): explicit boolean from the in-page confirmation panel, never window.confirm. */
export function canAdoptWithConfirmation(
  plan: { placements: ReadonlyArray<{ techId: string }> },
  confirmed: boolean | undefined,
): boolean {
  return confirmed === true || sensitiveTechsOf(plan).length === 0;
}

/** Legacy pure callback helper retained for unit tests only; production offline adoption never opens a dialog. */
export function consentConfirmed(plan: { placements: ReadonlyArray<{ techId: string }> }, ask: (message: string) => boolean): boolean {
  const sensitive = sensitiveTechsOf(plan);
  if (sensitive.length === 0) return true;
  const listed = sensitive.map((tech) => tech.name).join('、');
  return ask(`这个方案用到需要知情同意的传感器：${listed}。采用前请确认已向被监护者说明并取得同意。现在采用吗？`);
}
