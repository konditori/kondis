import {
  strengthControllerUpdatePreferences,
  type StrengthPreferencesUpdateDto,
} from "@kondis/sdk/effect";
import { getSdkRequestOptions } from "#lib/api.ts";
import { runRequest } from "#lib/effect.ts";
import { t } from "#lib/i18n.ts";
import type { Gym, WeightUnit } from "#lib/strength.ts";
import type { WorkoutStore } from "#lib/workout-store.svelte.ts";

type Preferences = WorkoutStore["doc"]["context"]["preferences"];

/** The lifter's gyms from the workout's preferences; none on a workout saved before gyms existed. */
export const gymsOf = (store: WorkoutStore): Gym[] =>
  ((store.doc.context.preferences as { gyms?: Gym[] }).gyms ?? []) as Gym[];

/** A gym's name, or the app's own name for a gym in its unit. */
export const gymName = (gym: Pick<Gym, "name" | "unit">): string =>
  gym.name ??
  t(gym.unit === "lb" ? "strength_gym_default_lb" : "strength_gym_default_kg");

export const unitName = (unit: WeightUnit): string =>
  t(unit === "lb" ? "strength_unit_lb_name" : "strength_unit_kg_name");

type GymSave = {
  gyms: Gym[];
  /** What the server has, for when the save fails. */
  saved: Preferences;
  result?: Promise<string | null>;
};

const running = new WeakMap<WorkoutStore, GymSave>();

/**
Saves the whole list of gyms. The workout shows them at once and takes the server's tidied list back; on
failure it goes back to what the server has and the error is returned. A list changed while another is being
saved is sent after it, so an older answer or request never undoes a newer edit.
*/
export async function saveGyms(
  store: WorkoutStore,
  gyms: Gym[],
): Promise<string | null> {
  const previous = $state.snapshot(
    store.doc.context.preferences,
  ) as Preferences;
  store.doc.context.preferences = {
    ...previous,
    gyms,
  } as unknown as Preferences;
  let save = running.get(store);
  if (save) save.gyms = gyms;
  else {
    save = { gyms, saved: previous };
    running.set(store, save);
    save.result = send(store, save);
  }
  return save.result!;
}

async function send(
  store: WorkoutStore,
  save: GymSave,
): Promise<string | null> {
  let sent: Gym[];
  let error: string | null;
  do {
    sent = save.gyms;
    try {
      save.saved = (await runRequest(
        strengthControllerUpdatePreferences(
          {
            strengthPreferencesUpdateDto: {
              gyms: sent as unknown as StrengthPreferencesUpdateDto["gyms"],
            },
          },
          getSdkRequestOptions(),
        ),
      )) as unknown as Preferences;
      error = null;
    } catch {
      error = t("could_not_save_gyms");
    }
  } while (save.gyms !== sent);
  running.delete(store);
  store.doc.context.preferences = save.saved;
  return error;
}

/** [gyms] with [gym] put in place of the one with its id, made the only active one in its unit if it is. */
export function replaceGym(gyms: readonly Gym[], gym: Gym): Gym[] {
  return gyms.map((one) =>
    one.id === gym.id
      ? gym
      : gym.active && one.unit === gym.unit
        ? { ...one, active: false }
        : one,
  );
}
