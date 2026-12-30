package app.kondis.data

import app.kondis.data.remote.KondisApiFactory
import app.kondis.data.settings.SettingsRepository
import app.kondis.model.ActivityPage
import app.kondis.model.ActivityTotals
import app.kondis.model.PersonSearchResult
import app.kondis.model.ProfileRecords
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import javax.inject.Inject
import javax.inject.Singleton

@Singleton
class SocialRepository
    @Inject
    constructor(
        private val apiFactory: KondisApiFactory,
        private val settingsRepository: SettingsRepository,
    ) {
        private suspend fun api() = apiFactory.create(settingsRepository.settings.first())

        /** The signed-in account, to tell its data from the last one's. */
        val account: Flow<String?> = settingsRepository.settings.map { it.accountKey }.distinctUntilChanged()

        suspend fun searchPeople(query: String): List<PersonSearchResult> = api().people(query.trim())

        suspend fun follow(id: String) = api().follow(id)

        suspend fun cancelFollowRequest(id: String) = api().cancelFollowRequest(id)

        suspend fun unfollow(id: String) = api().unfollow(id)

        suspend fun block(id: String) = api().block(id)

        suspend fun unblock(id: String) = api().unblock(id)

        /** The signed-in account's id, from settings, or asked of the server before the first sync stored it. */
        suspend fun ownId(): String = settingsRepository.settings.first().accountId ?: api().me().id

        suspend fun person(id: String): PersonSearchResult = api().person(id)

        suspend fun activities(
            id: String,
            cursor: String? = null,
        ): ActivityPage = api().personActivities(id, cursor)

        suspend fun totals(
            id: String,
            timeZone: String,
        ): ActivityTotals = api().personActivityTotals(id, timeZone)

        suspend fun records(id: String): ProfileRecords = api().personRecords(id)
    }
