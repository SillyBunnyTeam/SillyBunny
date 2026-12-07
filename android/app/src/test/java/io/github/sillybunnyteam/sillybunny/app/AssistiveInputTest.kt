package io.github.sillybunnyteam.sillybunny.app

import android.accessibilityservice.AccessibilityServiceInfo
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.util.ReflectionHelpers

/** Which accessibility services keep a hidden title bar docked ([drivesInput]). */
@RunWith(RobolectricTestRunner::class)
class AssistiveInputTest {
    private fun drives(capabilities: Int) = AccessibilityServiceInfo().also {
        ReflectionHelpers.callInstanceMethod<Unit>(
            it,
            "setCapabilities",
            ReflectionHelpers.ClassParameter.from(Int::class.javaPrimitiveType, capabilities),
        )
    }.drivesInput()

    @Test
    fun onlyAServiceThatReadsTheWindowAndActsForTheUserDrivesInput() {
        val retrieve = AccessibilityServiceInfo.CAPABILITY_CAN_RETRIEVE_WINDOW_CONTENT
        assertFalse("an autofill helper", drives(retrieve))
        assertTrue("touch exploration", drives(retrieve or AccessibilityServiceInfo.CAPABILITY_CAN_REQUEST_TOUCH_EXPLORATION))
        assertTrue("switch keys", drives(retrieve or AccessibilityServiceInfo.CAPABILITY_CAN_REQUEST_FILTER_KEY_EVENTS))
        assertTrue("gestures", drives(retrieve or AccessibilityServiceInfo.CAPABILITY_CAN_PERFORM_GESTURES))
        assertFalse("acts without reading the window", drives(AccessibilityServiceInfo.CAPABILITY_CAN_PERFORM_GESTURES))
    }
}
