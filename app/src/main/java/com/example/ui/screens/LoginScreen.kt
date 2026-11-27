package com.example.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AccountCircle
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Email
import androidx.compose.material.icons.rounded.LockReset
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.i18n.AppLanguage
import com.example.i18n.AppStrings
import com.example.ui.theme.StatusGreen
import com.example.ui.theme.StatusRed

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LoginScreen(
    language: AppLanguage,
    strings: AppStrings,
    isLoading: Boolean,
    errorMessage: String?,
    phoneCodeSentTo: String?,
    onSendPhoneCode: (String) -> Unit,
    onVerifyPhoneCode: (String) -> Unit,
    onChangePhoneNumber: () -> Unit,
    resetPasswordLoading: Boolean,
    resetPasswordSent: Boolean,
    resetPasswordError: String?,
    onLanguageChange: (AppLanguage) -> Unit,
    onGoogleSignInClick: () -> Unit,
    onEmailSignIn: (String, String) -> Unit,
    onSendResetEmail: (String) -> Unit,
    onClearResetFeedback: () -> Unit,
    onBackToHome: () -> Unit
) {
    var showForgotPassword by rememberSaveable { mutableStateOf(false) }
    var showEmailSignIn by rememberSaveable { mutableStateOf(false) }
    var resetEmail by rememberSaveable { mutableStateOf("") }
    var phoneNumber by rememberSaveable { mutableStateOf("") }
    var smsCode by remember(phoneCodeSentTo) { mutableStateOf("") }

    BackHandler {
        if (showForgotPassword) {
            showForgotPassword = false
            onClearResetFeedback()
        } else if (phoneCodeSentTo != null) {
            onChangePhoneNumber()
        } else {
            onBackToHome()
        }
    }

    Scaffold(
        contentWindowInsets = WindowInsets.safeDrawing,
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = if (showForgotPassword) strings.forgotPasswordTitle else strings.loginTitle,
                        fontWeight = FontWeight.Bold
                    )
                },
                navigationIcon = {
                    IconButton(
                        onClick = {
                            if (showForgotPassword) {
                                showForgotPassword = false
                                onClearResetFeedback()
                            } else if (phoneCodeSentTo != null) {
                                onChangePhoneNumber()
                            } else {
                                onBackToHome()
                            }
                        },
                        modifier = Modifier.testTag("login_back_to_home_button")
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = strings.homeBackLabel
                        )
                    }
                },
                actions = {
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        modifier = Modifier.padding(end = 12.dp)
                    ) {
                        FilterChip(
                            selected = language == AppLanguage.VI,
                            onClick = { onLanguageChange(AppLanguage.VI) },
                            label = { Text("VI") },
                            modifier = Modifier.testTag("login_lang_vi_chip")
                        )
                        FilterChip(
                            selected = language == AppLanguage.EN,
                            onClick = { onLanguageChange(AppLanguage.EN) },
                            label = { Text("EN") },
                            modifier = Modifier.testTag("login_lang_en_chip")
                        )
                    }
                }
            )
        }
    ) { innerPadding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(innerPadding)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 20.dp),
            contentAlignment = Alignment.Center
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 460.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp)
            ) {
                if (!showForgotPassword) {
                    // Sign In Card (Google Sign-In via Jetpack Credential Manager)
                    Card(
                        shape = RoundedCornerShape(22.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(
                            modifier = Modifier.padding(22.dp),
                            verticalArrangement = Arrangement.spacedBy(14.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Image(
                                painter = painterResource(id = R.drawable.batterysafe_icon_1795702071069),
                                contentDescription = strings.appName,
                                modifier = Modifier
                                    .size(56.dp)
                                    .clip(RoundedCornerShape(16.dp))
                            )

                            Text(
                                text = strings.loginTitle,
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.Bold
                            )

                            Text(
                                text = strings.loginSubtitle,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )

                            if (!errorMessage.isNullOrBlank()) {
                                Text(
                                    text = errorMessage,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = StatusRed
                                )
                            }

                            if (isLoading) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(24.dp),
                                    strokeWidth = 2.dp
                                )
                            }

                            if (phoneCodeSentTo == null) {
                                OutlinedTextField(
                                    value = phoneNumber,
                                    onValueChange = { phoneNumber = it },
                                    label = { Text(strings.phoneNumberLabel) },
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
                                    singleLine = true,
                                    enabled = !isLoading,
                                    modifier = Modifier.fillMaxWidth().testTag("phone_number_input")
                                )
                                Text(
                                    strings.phoneSmsNotice,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                                Button(
                                    onClick = { onSendPhoneCode(phoneNumber) },
                                    enabled = phoneNumber.isNotBlank() && !isLoading,
                                    modifier = Modifier.fillMaxWidth().testTag("send_sms_code_button")
                                ) {
                                    Text(strings.sendPhoneCode)
                                }
                                Button(
                                    onClick = onGoogleSignInClick,
                                    enabled = !isLoading,
                                    shape = RoundedCornerShape(14.dp),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(52.dp)
                                        .testTag("google_sign_in_button")
                                ) {
                                    Icon(
                                        imageVector = Icons.Rounded.AccountCircle,
                                        contentDescription = null
                                    )
                                    Spacer(Modifier.width(8.dp))
                                    Text(
                                        text = strings.continueWithGoogle,
                                        fontWeight = FontWeight.SemiBold
                                    )
                                }

                                TextButton(
                                    onClick = { showEmailSignIn = !showEmailSignIn },
                                    enabled = !isLoading
                                ) {
                                    Text(strings.emailSignIn)
                                }
                                if (showEmailSignIn) {
                                    var email by rememberSaveable { mutableStateOf("") }
                                    var password by remember { mutableStateOf("") }
                                    OutlinedTextField(
                                        value = email,
                                        onValueChange = { email = it },
                                        label = { Text(strings.emailLabel) },
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
                                        modifier = Modifier.fillMaxWidth(),
                                        singleLine = true,
                                        enabled = !isLoading
                                    )
                                    OutlinedTextField(
                                        value = password,
                                        onValueChange = { password = it },
                                        label = { Text(strings.passwordLabel) },
                                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                                        visualTransformation = PasswordVisualTransformation(),
                                        modifier = Modifier.fillMaxWidth(),
                                        singleLine = true,
                                        enabled = !isLoading
                                    )
                                    Button(
                                        onClick = { onEmailSignIn(email, password) },
                                        enabled = !isLoading && "@" in email && password.isNotEmpty(),
                                        modifier = Modifier.fillMaxWidth()
                                    ) { Text(strings.emailSignIn) }
                                }

                                TextButton(
                                    onClick = {
                                        showForgotPassword = true
                                        onClearResetFeedback()
                                    },
                                    enabled = !isLoading,
                                modifier = Modifier.testTag("forgot_password_toggle")
                                ) {
                                    Text(strings.forgotPasswordLink)
                                }
                            } else {
                                Text(strings.phoneCodeSent(phoneCodeSentTo))
                                OutlinedTextField(
                                    value = smsCode,
                                    onValueChange = { smsCode = it.filter { digit -> digit in '0'..'9' }.take(6) },
                                    label = { Text(strings.phoneCodeLabel) },
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                    singleLine = true,
                                    enabled = !isLoading,
                                    modifier = Modifier.fillMaxWidth().testTag("sms_code_input")
                                )
                                Button(
                                    onClick = { onVerifyPhoneCode(smsCode) },
                                    enabled = smsCode.length == 6 && !isLoading,
                                    modifier = Modifier.fillMaxWidth().testTag("verify_sms_code_button")
                                ) {
                                    Text(strings.verifyPhoneCode)
                                }
                                TextButton(onClick = onChangePhoneNumber, enabled = !isLoading) {
                                    Text(strings.changePhoneNumber)
                                }
                            }
                        }
                    }
                } else {
                    // Dedicated Forgot Password Section
                    Card(
                        shape = RoundedCornerShape(22.dp),
                        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
                        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(
                            modifier = Modifier.padding(22.dp),
                            verticalArrangement = Arrangement.spacedBy(14.dp)
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(
                                    imageVector = Icons.Rounded.LockReset,
                                    contentDescription = null,
                                    tint = MaterialTheme.colorScheme.primary
                                )
                                Spacer(Modifier.width(8.dp))
                                Text(
                                    text = strings.forgotPasswordTitle,
                                    style = MaterialTheme.typography.titleLarge,
                                    fontWeight = FontWeight.Bold
                                )
                            }

                            Text(
                                text = strings.forgotPasswordDesc,
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )

                            OutlinedTextField(
                                value = resetEmail,
                                onValueChange = { resetEmail = it },
                                label = { Text(strings.emailLabel) },
                                leadingIcon = {
                                    Icon(Icons.Rounded.Email, contentDescription = null)
                                },
                                singleLine = true,
                                keyboardOptions = KeyboardOptions(
                                    keyboardType = KeyboardType.Email,
                                    imeAction = ImeAction.Done
                                ),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("forgot_password_email_input")
                            )

                            Text(
                                text = strings.resetUsernameNote,
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )

                            if (resetPasswordSent) {
                                Surface(
                                    shape = RoundedCornerShape(12.dp),
                                    color = StatusGreen.copy(alpha = 0.14f)
                                ) {
                                    Row(
                                        modifier = Modifier.padding(12.dp),
                                        verticalAlignment = Alignment.Top
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.CheckCircle,
                                            contentDescription = null,
                                            tint = StatusGreen,
                                            modifier = Modifier.size(18.dp)
                                        )
                                        Spacer(Modifier.width(8.dp))
                                        Text(
                                            text = strings.resetEmailSent,
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = StatusGreen
                                        )
                                    }
                                }
                            }

                            if (!resetPasswordError.isNullOrBlank()) {
                                Text(
                                    text = resetPasswordError,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = StatusRed
                                )
                            }

                            Button(
                                onClick = { onSendResetEmail(resetEmail) },
                                enabled = !resetPasswordLoading,
                                shape = RoundedCornerShape(14.dp),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(50.dp)
                                    .testTag("forgot_password_submit_button")
                            ) {
                                if (resetPasswordLoading) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(20.dp),
                                        strokeWidth = 2.dp,
                                        color = MaterialTheme.colorScheme.onPrimary
                                    )
                                } else {
                                    Text(
                                        text = strings.sendResetEmailBtn,
                                        fontWeight = FontWeight.SemiBold
                                    )
                                }
                            }

                            TextButton(
                                onClick = {
                                    showForgotPassword = false
                                    onClearResetFeedback()
                                },
                                modifier = Modifier
                                    .align(Alignment.CenterHorizontally)
                                    .testTag("forgot_password_back_button")
                            ) {
                                Text(strings.backToLoginBtn)
                            }
                        }
                    }
                }
            }
        }
    }
}
