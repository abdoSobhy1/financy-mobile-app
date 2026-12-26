import { styles } from "./SignInScreen.styles";
import { useSignInScreen } from "../hooks/useSignInScreen";

import React from "react";
import { ActivityIndicator, Image, KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, TouchableOpacity, View } from "react-native";

import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { AmbientGlowBackground, Button } from "../../../shared/ui";

// Actual app logo (same asset used for the launcher icon in app.json)
const APP_LOGO = require("../../../../assets/icon.png");

export const SignInScreen: React.FC = () => {
  const { colors, typography, radius } = useAppTheme();
  const {
    email,
    setEmail,
    password,
    setPassword,
    displayName,
    setDisplayName,
    isSignUp,
    setIsSignUp,
    showPassword,
    setShowPassword,
    focusedField,
    setFocusedField,
    errors,
    setErrors,
    nameRef,
    emailRef,
    passwordRef,
    loading,
    handleSignIn,
    handleContinueAsGuest,
    handleSignUp,
    handleForgotPassword
  } = useSignInScreen();

  const renderLogo = () => (
    <View style={styles.logoContainer}>
      <Image
        source={APP_LOGO}
        style={styles.logoImage}
        resizeMode="cover"
        accessibilityLabel="Financy logo"
      />
      <Text
        style={[typography.h1, { color: colors.onBackground, fontSize: 36, lineHeight: 44 }]}
        numberOfLines={1}
      >
        Financy
      </Text>
    </View>
  );

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <AmbientGlowBackground variant="hero" />
      <ScrollView contentContainerStyle={styles.scrollContainer} showsVerticalScrollIndicator={false}>

        {renderLogo()}

        <View style={{ alignItems: "center", marginBottom: 32, width: "100%" }}>
          <Text
            accessibilityRole="header"
            style={[
              typography.h1,
              { color: colors.onBackground, marginBottom: 8, fontSize: 28, lineHeight: 36, width: "100%", textAlign: "center" },
            ]}
          >
            {isSignUp ? "Create account" : "Sign in"}
          </Text>
          <Text style={[typography.bodyMedium, { color: colors.onSurfaceVariant, textAlign: "center", width: "100%" }]}>
            {isSignUp ? "Back up your budgets and wallets across devices." : "Sync your budgets and wallets across devices."}
          </Text>
        </View>

        <View style={{ width: "100%", gap: 24 }}>

          {isSignUp && (
            <View>
              <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>Name</Text>
              <View style={[
                styles.inputContainer,
                {
                  backgroundColor: colors.surfaceVariant,
                  borderColor: errors.name ? colors.error : focusedField === "name" ? colors.primary : colors.outlineVariant,
                }
              ]}>
                <Ionicons name="person-outline" size={20} color={colors.onSurfaceVariant} style={styles.inputIcon} />
                <TextInput
                  ref={nameRef}
                  style={[styles.input, { color: colors.onBackground }]}
                  placeholder="Your name"
                  placeholderTextColor={colors.onSurfaceVariant}
                  value={displayName}
                  onChangeText={(text) => {
                    setDisplayName(text);
                    if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
                  }}
                  returnKeyType="next"
                  blurOnSubmit={false}
                  onSubmitEditing={() => emailRef.current?.focus()}
                  onFocus={() => setFocusedField("name")}
                  onBlur={() => setFocusedField(null)}
                />
              </View>
              {errors.name && (
                <Text style={{ color: colors.error, fontSize: 12, marginTop: 4, fontWeight: "600" }}>
                  {errors.name}
                </Text>
              )}
            </View>
          )}

          <View>
            <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>Email</Text>
            <View style={[
              styles.inputContainer,
              {
                backgroundColor: colors.surfaceVariant,
                borderColor: errors.email ? colors.error : focusedField === "email" ? colors.primary : colors.outlineVariant,
              }
            ]}>
              <Ionicons name="mail-outline" size={20} color={colors.onSurfaceVariant} style={styles.inputIcon} />
              <TextInput
                ref={emailRef}
                style={[styles.input, { color: colors.onBackground }]}
                placeholder="name@example.com"
                placeholderTextColor={colors.onSurfaceVariant}
                value={email}
                onChangeText={(text) => {
                  setEmail(text);
                  if (errors.email) setErrors((prev) => ({ ...prev, email: undefined }));
                }}
                keyboardType="email-address"
                autoCapitalize="none"
                returnKeyType="next"
                blurOnSubmit={false}
                onSubmitEditing={() => passwordRef.current?.focus()}
                onFocus={() => setFocusedField("email")}
                onBlur={() => setFocusedField(null)}
              />
            </View>
            {errors.email && (
              <Text style={{ color: colors.error, fontSize: 12, marginTop: 4, fontWeight: "600" }}>
                {errors.email}
              </Text>
            )}
          </View>

          <View>
            <Text style={[typography.label, { color: colors.onSurfaceVariant, marginBottom: 8 }]}>Password</Text>
            <View style={[
              styles.inputContainer,
              {
                backgroundColor: colors.surfaceVariant,
                borderColor: errors.password ? colors.error : focusedField === "password" ? colors.primary : colors.outlineVariant,
              }
            ]}>
              <Ionicons name="lock-closed-outline" size={20} color={colors.onSurfaceVariant} style={styles.inputIcon} />
              <TextInput
                ref={passwordRef}
                style={[styles.input, { color: colors.onBackground }]}
                placeholder="••••••••"
                placeholderTextColor={colors.onSurfaceVariant}
                value={password}
                onChangeText={(text) => {
                  setPassword(text);
                  if (errors.password) setErrors((prev) => ({ ...prev, password: undefined }));
                }}
                secureTextEntry={!showPassword}
                returnKeyType="done"
                onSubmitEditing={isSignUp ? handleSignUp : handleSignIn}
                onFocus={() => setFocusedField("password")}
                onBlur={() => setFocusedField(null)}
              />
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel={showPassword ? "Hide password" : "Show password"}
                hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                onPress={() => setShowPassword(!showPassword)}>
                <Ionicons name={showPassword ? "eye-off-outline" : "eye-outline"} size={20} color={colors.onSurfaceVariant} />
              </TouchableOpacity>
            </View>
            {errors.password && (
              <Text style={{ color: colors.error, fontSize: 12, marginTop: 4, fontWeight: "600" }}>
                {errors.password}
              </Text>
            )}
          </View>

          {!isSignUp && (
            <TouchableOpacity
              accessibilityRole="button"
              hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
              onPress={handleForgotPassword}
              style={{ alignSelf: "flex-end" }}>
              <Text style={[typography.label, { color: colors.primary, fontWeight: "600" }]}>Forgot password?</Text>
            </TouchableOpacity>
          )}

          <Button
            title={isSignUp ? "Create account" : "Sign in"}
            onPress={isSignUp ? handleSignUp : handleSignIn}
            loading={loading}
            size="large"
            fullWidth
            style={{ marginTop: 8 }}
          />

          <View style={styles.dividerRow}>
            <View style={[styles.dividerLine, { backgroundColor: colors.outlineVariant }]} />
            <Text style={[typography.bodySmall, { color: colors.onSurfaceVariant, paddingHorizontal: 12 }]}>
              or
            </Text>
            <View style={[styles.dividerLine, { backgroundColor: colors.outlineVariant }]} />
          </View>

          <Button
            title="Continue without an account"
            variant="secondary"
            icon="person-circle-outline"
            size="large"
            fullWidth
            disabled={loading}
            onPress={handleContinueAsGuest}
          />
          <Text
            style={[
              typography.bodySmall,
              {
                color: colors.onSurfaceVariant,
                textAlign: "center",
                marginTop: -12,
              },
            ]}
          >
            Stored on this device only. Cloud backup is off.
          </Text>

        </View>

        <View style={{ flexDirection: "row", justifyContent: "center", alignItems: "center", marginTop: 32 }}>
          <Text style={[typography.bodyMedium, { color: colors.onSurfaceVariant }]}>
            {isSignUp ? "Already have an account? " : "Don't have an account? "}
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
            onPress={() => setIsSignUp(!isSignUp)}>
            <Text style={[typography.bodyMedium, { color: colors.onBackground, fontWeight: "600" }]}>
              {isSignUp ? "Sign in" : "Sign up"}
            </Text>
          </TouchableOpacity>
        </View>

      </ScrollView>
    </KeyboardAvoidingView>
  );
};

export default SignInScreen;
