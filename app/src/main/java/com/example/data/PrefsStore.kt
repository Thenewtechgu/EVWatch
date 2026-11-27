package com.example.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.example.i18n.AppLanguage
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.dataStore: DataStore<Preferences> by preferencesDataStore(name = "batterysafe_prefs")

data class StoredSession(
    val accessToken: String,
    val refreshToken: String,
    val userId: String,
    val email: String
)

class PrefsStore(private val context: Context) {

    private object Keys {
        val LANGUAGE = stringPreferencesKey("language")
        val ACTIVE_DEVICE_ID = stringPreferencesKey("active_device_id")
        val ACCESS_TOKEN = stringPreferencesKey("access_token")
        val REFRESH_TOKEN = stringPreferencesKey("refresh_token")
        val USER_ID = stringPreferencesKey("user_id")
        val USER_EMAIL = stringPreferencesKey("user_email")
    }

    val languageFlow: Flow<AppLanguage> = context.dataStore.data.map { prefs ->
        when (prefs[Keys.LANGUAGE]) {
            AppLanguage.EN.code -> AppLanguage.EN
            else -> AppLanguage.VI // Default language is Vietnamese
        }
    }

    val activeDeviceIdFlow: Flow<String?> = context.dataStore.data.map { prefs ->
        prefs[Keys.ACTIVE_DEVICE_ID]
    }

    val sessionFlow: Flow<StoredSession?> = context.dataStore.data.map { prefs ->
        val access = prefs[Keys.ACCESS_TOKEN]
        val refresh = prefs[Keys.REFRESH_TOKEN]
        val userId = prefs[Keys.USER_ID]
        val email = prefs[Keys.USER_EMAIL]
        if (!access.isNullOrBlank() && !refresh.isNullOrBlank() && !userId.isNullOrBlank()) {
            StoredSession(access, refresh, userId, email.orEmpty())
        } else {
            null
        }
    }

    suspend fun setLanguage(language: AppLanguage) {
        context.dataStore.edit { it[Keys.LANGUAGE] = language.code }
    }

    suspend fun setActiveDeviceId(deviceId: String?) {
        context.dataStore.edit { prefs ->
            if (deviceId == null) prefs.remove(Keys.ACTIVE_DEVICE_ID)
            else prefs[Keys.ACTIVE_DEVICE_ID] = deviceId
        }
    }

    suspend fun saveSession(session: StoredSession?) {
        context.dataStore.edit { prefs ->
            if (session == null) {
                prefs.remove(Keys.ACCESS_TOKEN)
                prefs.remove(Keys.REFRESH_TOKEN)
                prefs.remove(Keys.USER_ID)
                prefs.remove(Keys.USER_EMAIL)
                prefs.remove(Keys.ACTIVE_DEVICE_ID)
            } else {
                prefs[Keys.ACCESS_TOKEN] = session.accessToken
                prefs[Keys.REFRESH_TOKEN] = session.refreshToken
                prefs[Keys.USER_ID] = session.userId
                prefs[Keys.USER_EMAIL] = session.email
            }
        }
    }
}
