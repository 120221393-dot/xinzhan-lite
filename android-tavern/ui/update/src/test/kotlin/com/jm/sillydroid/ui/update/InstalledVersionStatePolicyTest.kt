package com.jm.sillydroid.ui.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class InstalledVersionStatePolicyTest {

    @Test
    fun `missing marker with same-version ready state clears residue`() {
        // 旧版本（无标记）应用内更新到 1.0.1.14 后首次启动。
        val decision = decideInstalledVersionCleanup(
            currentVersionName = "1.0.1.14+tavern.plignins-1",
            lastSeenVersionName = null,
            availableReleaseVersionName = "1.0.1.14+tavern.plignins-1",
            downloadStateVersionName = "1.0.1.14+tavern.plignins-1"
        )
        assertTrue(decision.clearAvailableRelease)
        assertTrue(decision.clearDownloadState)
        assertTrue(decision.updateLastSeenVersionName)
    }

    @Test
    fun `old marker with same-version ready state clears residue`() {
        // 在 1.0.1.13 下载 1.0.1.14 并安装后首次启动，标记仍是旧版本。
        val decision = decideInstalledVersionCleanup(
            currentVersionName = "1.0.1.14",
            lastSeenVersionName = "1.0.1.13",
            availableReleaseVersionName = "1.0.1.14",
            downloadStateVersionName = "1.0.1.14"
        )
        assertTrue(decision.clearAvailableRelease)
        assertTrue(decision.clearDownloadState)
        assertTrue(decision.updateLastSeenVersionName)
    }

    @Test
    fun `matching marker keeps same-version reinstall state`() {
        // 同版本重新安装：下载的同版本包重启后仍应保留可安装状态。
        val decision = decideInstalledVersionCleanup(
            currentVersionName = "1.0.1.14",
            lastSeenVersionName = "1.0.1.14",
            availableReleaseVersionName = "1.0.1.14",
            downloadStateVersionName = "1.0.1.14"
        )
        assertFalse(decision.clearAvailableRelease)
        assertFalse(decision.clearDownloadState)
        assertFalse(decision.updateLastSeenVersionName)
    }

    @Test
    fun `stale cached versions cleared even when marker matches`() {
        val decision = decideInstalledVersionCleanup(
            currentVersionName = "1.0.1.14",
            lastSeenVersionName = "1.0.1.14",
            availableReleaseVersionName = "1.0.1.13",
            downloadStateVersionName = "1.0.1.12"
        )
        assertTrue(decision.clearAvailableRelease)
        assertTrue(decision.clearDownloadState)
        assertFalse(decision.updateLastSeenVersionName)
    }

    @Test
    fun `newer cached versions kept after version change`() {
        // 升级到 1.0.1.14 时已缓存 1.0.1.15 的更新提示，应保留。
        val decision = decideInstalledVersionCleanup(
            currentVersionName = "1.0.1.14",
            lastSeenVersionName = "1.0.1.13",
            availableReleaseVersionName = "1.0.1.15",
            downloadStateVersionName = "1.0.1.15"
        )
        assertFalse(decision.clearAvailableRelease)
        assertFalse(decision.clearDownloadState)
        assertTrue(decision.updateLastSeenVersionName)
    }

    @Test
    fun `first run without cached state only writes marker`() {
        val decision = decideInstalledVersionCleanup(
            currentVersionName = "1.0.1.14",
            lastSeenVersionName = null,
            availableReleaseVersionName = null,
            downloadStateVersionName = null
        )
        assertFalse(decision.clearAvailableRelease)
        assertFalse(decision.clearDownloadState)
        assertTrue(decision.updateLastSeenVersionName)
    }

    @Test
    fun `blank current version clears nothing`() {
        val decision = decideInstalledVersionCleanup(
            currentVersionName = " ",
            lastSeenVersionName = null,
            availableReleaseVersionName = "1.0.1.14",
            downloadStateVersionName = "1.0.1.14"
        )
        assertFalse(decision.clearAvailableRelease)
        assertFalse(decision.clearDownloadState)
        assertFalse(decision.updateLastSeenVersionName)
    }

    @Test
    fun `version comparison handles suffix and numeric tokens`() {
        assertEquals(
            0,
            compareAppVersionNames("1.0.1.14+tavern.plignins-1", "1.0.1.14+tavern.plignins-1")
        )
        assertTrue(compareAppVersionNames("1.0.1.9", "1.0.1.14") < 0)
        assertTrue(compareAppVersionNames("1.0.1.15", "1.0.1.14") > 0)
    }
}
