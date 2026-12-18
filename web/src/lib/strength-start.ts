import { strengthControllerStart } from "@kondis/sdk/effect";
import { goto } from "$app/navigation";
import { getSdkRequestOptions } from "#lib/api.ts";
import { runRequest } from "#lib/effect.ts";
import { uuid } from "#lib/strength.ts";

/**
 * Starts a strength workout, empty or from a past workout or a routine, and
 * opens it. A workout that is already open (409) is opened instead.
 */
export async function startWorkout({
  repeatWorkoutId,
  routineId,
}: { repeatWorkoutId?: string; routineId?: string } = {}): Promise<void> {
  try {
    await runRequest(
      strengthControllerStart(
        {
          workoutCreateDto: {
            id: uuid(),
            startedAt: new Date().toISOString(),
            timezoneOffsetMinutes: -new Date().getTimezoneOffset(),
            repeatWorkoutId,
            routineId,
          },
        },
        getSdkRequestOptions(),
      ),
    );
  } catch (cause) {
    if ((cause as { status?: number }).status !== 409) throw cause;
  }
  await goto("/train/workout");
}
