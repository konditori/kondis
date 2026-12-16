package app.kondis.strength

import java.util.UUID
import kotlin.math.abs

/** The ids the server gives the two gyms every lifter starts with, before they are first saved. */
internal const val DEFAULT_KG_GYM_ID = "00000000-0000-4000-8000-00000000006b"
internal const val DEFAULT_LB_GYM_ID = "00000000-0000-4000-8000-00000000006c"

/** A plate count with no limit, as the lifter's pair counts in `plates` record it: more than any bar takes. */
internal const val UNLIMITED_PLATES = 100

/** StrengthLog's barbells, in kilos: Olympic, women's, technique and the lighter bars a gym has about. */
internal val KG_BARS = listOf(30.0, 20.0, 15.0, 12.0, 10.0, 7.5, 2.5)

/** A US gym's bars, in pounds, as StrengthLog lists them. */
internal val LB_BARS = listOf(65.0, 52.0, 45.0, 44.0, 35.0, 25.0, 22.0, 17.0)

private val KG_PLATES = listOf(25.0, 20.0, 15.0, 10.0, 5.0, 2.5, 1.25)
private val LB_PLATE_WEIGHTS = listOf(55.0, 45.0, 35.0, 25.0, 10.0, 5.0, 2.5)

/** The colours a plate can be given, as StrengthLog offers them: its plate colours and a few more. */
internal val PLATE_PALETTE =
    listOf(
        "#B83A3A",
        "#1F5F99",
        "#D9B84A",
        "#3F7350",
        "#D7D9DC",
        "#1E1E1E",
        "#4A4A4A",
        "#3D8FD1",
        "#E8D36A",
        "#5FA26E",
        "#E07B2E",
        "#7A4FA3",
    )

/** A new gym in [unit], stocked as StrengthLog stocks a new profile: plenty of every usual plate. */
internal fun newGym(
    unit: String,
    name: String? = null,
    id: String = UUID.randomUUID().toString(),
): Gym =
    if (unit == "lb") {
        Gym(id, name, "lb", false, LB_BARS, 45.0, LB_PLATE_WEIGHTS.map { GymPlate(it) }, 5.5, false)
    } else {
        Gym(id, name, "kg", false, KG_BARS, 20.0, KG_PLATES.map { GymPlate(it) }, 2.5, false)
    }

/**
 * The gyms to load from. A workout cached before gyms, or a server that sent none, gets the two the server would
 * derive: the lifter's kilo bar, collar and plates, and a US gym in pounds. Either way each unit has one active gym.
 */
internal fun StrengthPreferences.gymList(): List<Gym> {
    val base =
        gyms.ifEmpty {
            listOf(
                Gym(
                    id = DEFAULT_KG_GYM_ID,
                    unit = "kg",
                    active = true,
                    bars = (KG_BARS + barKg).distinct().sortedDescending(),
                    bar = barKg,
                    plates =
                        plates.map {
                            GymPlate(it.weightKg, it.count.takeIf { count -> count < UNLIMITED_PLATES })
                        },
                    collar = if (collarKg > 0) collarKg else 2.5,
                    collarOn = collarKg > 0,
                ),
                newGym("lb", id = DEFAULT_LB_GYM_ID).copy(active = true),
            )
        }
    val complete =
        base +
            listOf("kg", "lb").filter { unit -> base.none { it.unit == unit } }.map { unit ->
                newGym(unit, id = if (unit == "kg") DEFAULT_KG_GYM_ID else DEFAULT_LB_GYM_ID).copy(active = true)
            }
    return complete.map { gym -> gym.copy(active = gym.id == activeIn(complete, gym.unit).id) }
}

private fun activeIn(
    gyms: List<Gym>,
    unit: String,
): Gym = gyms.firstOrNull { it.unit == unit && it.active } ?: gyms.first { it.unit == unit }

/** The gym sets in [unit] load from. */
internal fun List<Gym>.activeGym(unit: String): Gym = activeIn(this, if (unit == "lb") "lb" else "kg")

/** [gym] in place of the gym with its id, or added when it is new. */
internal fun List<Gym>.withGym(gym: Gym): List<Gym> =
    if (any { it.id == gym.id }) {
        map {
            if (it.id ==
                gym.id
            ) {
                gym
            } else {
                it
            }
        }
    } else {
        this + gym
    }

/** [id] made the active gym of its unit. */
internal fun List<Gym>.withActive(id: String): List<Gym> {
    val unit = firstOrNull { it.id == id }?.unit ?: return this
    return map { if (it.unit == unit) it.copy(active = it.id == id) else it }
}

/** The gyms without [id], unless it is the last of its unit; the next of its unit takes over when it was active. */
internal fun List<Gym>.withoutGym(id: String): List<Gym>? {
    val gym = firstOrNull { it.id == id } ?: return this
    val rest = filter { it.id != id }
    val next = rest.firstOrNull { it.unit == gym.unit } ?: return null
    return if (gym.active) rest.withActive(next.id) else rest
}

/** The bar in [bars] closest to [weight]. */
internal fun nearestBar(
    bars: List<Double>,
    weight: Double,
): Double? = bars.minByOrNull { abs(it - weight) }
