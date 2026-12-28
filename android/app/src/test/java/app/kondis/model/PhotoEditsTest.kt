package app.kondis.model

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

@OptIn(ExperimentalCoroutinesApi::class)
class PhotoEditsTest {
    private val photos =
        listOf(
            ActivityImage("a", sortOrder = 0),
            ActivityImage("b", sortOrder = 1),
            ActivityImage("c", sortOrder = 2),
        )

    @Test
    fun untouchedPhotosAskForNothing() {
        assertTrue(photoChanges(photos, listOf("a", "b", "c")).isEmpty)
    }

    @Test
    fun removingAPhotoLeavesTheOthersNumbersAlone() {
        assertEquals(PhotoChanges(remove = listOf("b")), photoChanges(photos, listOf("a", "c")))
    }

    @Test
    fun reorderingSendsOnlyThePhotosThatMoved() {
        assertEquals(
            PhotoChanges(reorder = listOf("c" to 0, "a" to 2)),
            photoChanges(photos, listOf("c", "b", "a")),
        )
    }

    @Test
    fun keptPhotosAreNumberedFromZeroAfterARemovalAndAMove() {
        val gappy =
            listOf(
                ActivityImage("a", sortOrder = 0),
                ActivityImage("b", sortOrder = 4),
                ActivityImage("c", sortOrder = 9),
            )
        assertEquals(
            PhotoChanges(remove = listOf("b"), reorder = listOf("c" to 0, "a" to 1)),
            photoChanges(gappy, listOf("c", "a")),
        )
    }

    @Test
    fun unknownPhotosAreIgnored() {
        assertTrue(photoChanges(photos, listOf("a", "z", "b", "c")).isEmpty)
    }

    @Test
    fun movedClampsTheTarget() {
        assertEquals(listOf("c", "a", "b"), listOf("a", "b", "c").moved(2, 0))
        assertEquals(listOf("b", "c", "a"), listOf("a", "b", "c").moved(0, 9))
        assertEquals(listOf("a", "b"), listOf("a", "b").moved(5, 0))
    }

    /** A server that answers only when told, and the changes it was sent in the order they came. */
    private class SlowServer(
        private val test: TestScope,
    ) {
        val sent = mutableListOf<String>()
        private val answers = mutableMapOf<String, CompletableDeferred<Unit>>()

        /** Saves [changes], and says how that went. */
        fun save(changes: PhotoChanges) =
            test
                .async {
                    runCatching {
                        changes.send(
                            remove = { id -> request("remove $id") },
                            reorder = { id, sortOrder -> request("$id to $sortOrder") },
                        )
                    }
                }.also { test.runCurrent() }

        private suspend fun request(name: String) {
            sent += name
            CompletableDeferred<Unit>().also { answers[name] = it }.await()
        }

        fun answer(vararg names: String) {
            names.forEach { answers.getValue(it).complete(Unit) }
            test.runCurrent()
        }

        fun fail(name: String) {
            answers.getValue(name).completeExceptionally(IOException(name))
            test.runCurrent()
        }
    }

    private fun places(vararg ids: String) = ids.mapIndexed { sortOrder, id -> id to sortOrder }

    @Test
    fun fourPhotosAreOnTheirWayAtMost() =
        runTest {
            val server = SlowServer(this)
            val saved = server.save(PhotoChanges(reorder = places("a", "b", "c", "d", "e", "f")))
            assertEquals(listOf("a to 0", "b to 1", "c to 2", "d to 3"), server.sent)
            server.answer("c to 2")
            assertEquals(listOf("e to 4"), server.sent.drop(4))
            server.answer("a to 0", "b to 1", "d to 3", "e to 4")
            assertEquals(listOf("f to 5"), server.sent.drop(5))
            assertFalse(saved.isCompleted)
            server.answer("f to 5")
            assertTrue(saved.await().isSuccess)
        }

    @Test
    fun noPhotoMovesBeforeEveryRemovalHasEnded() =
        runTest {
            val server = SlowServer(this)
            val saved = server.save(PhotoChanges(remove = listOf("x", "y"), reorder = places("a")))
            server.answer("remove y")
            assertEquals(listOf("remove x", "remove y"), server.sent)
            server.answer("remove x")
            assertEquals(listOf("a to 0"), server.sent.drop(2))
            server.answer("a to 0")
            assertTrue(saved.await().isSuccess)
        }

    @Test
    fun aFailureStopsTheRestAndIsReportedOnceTheOthersHaveEnded() =
        runTest {
            val server = SlowServer(this)
            val saved = server.save(PhotoChanges(remove = listOf("v", "w", "x", "y", "z"), reorder = places("a")))
            server.fail("remove w")
            server.answer("remove v", "remove x")
            assertFalse(saved.isCompleted)
            server.fail("remove y")
            assertEquals("remove w", saved.await().exceptionOrNull()?.message)
            assertEquals(listOf("remove v", "remove w", "remove x", "remove y"), server.sent)
        }

    @Test
    fun leavingTheScreenSendsNoMore() =
        runTest {
            val server = SlowServer(this)
            val saved = server.save(PhotoChanges(reorder = places("a", "b", "c", "d", "e")))
            saved.cancelAndJoin()
            assertEquals(4, server.sent.size)
        }
}
