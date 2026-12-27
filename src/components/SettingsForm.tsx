// Shared chrome for the Profile sub-screens (Personal details, Loyalty
// cards, Change password, Contact us). Extracted so those four cannot drift
// apart visually — the alternative is four hand-rolled headers and four
// slightly different text inputs, which is exactly how a settings area ends
// up looking assembled rather than designed.
import React from "react";
import { control, text } from "@/theme/type";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Path } from "react-native-svg";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";

export function SettingsScreenFrame({
  title,
  onBack,
  children,
  footer,
}: {
  title: string;
  onBack: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <View style={styles.nav}>
        <Pressable
          style={({ pressed }) => [styles.back, pressed && styles.backPressed]}
          onPress={onBack}
          accessibilityRole="button"
          accessibilityLabel="Go back"
          hitSlop={8}
        >
          <Svg width={17} height={17} viewBox="0 0 24 24" fill="none">
            <Path d="m15 6-6 6 6 6" stroke={colors.navy} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
          </Svg>
        </Pressable>
        <Text style={styles.navTitle}>{title}</Text>
      </View>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        keyboardVerticalOffset={Platform.OS === "ios" ? 8 : 0}
      >
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {children}
        </ScrollView>
        {footer ? <View style={styles.footer}>{footer}</View> : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

interface FieldProps extends TextInputProps {
  label: string;
  hint?: string;
  optional?: boolean;
}

export function Field({ label, hint, optional, style, ...input }: FieldProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>
        {label}
        {optional ? <Text style={styles.optional}> (optional)</Text> : null}
      </Text>
      <TextInput
        style={[styles.input, !!input.multiline && styles.inputMultiline, style]}
        placeholderTextColor={colors.muted2}
        {...input}
      />
      {!!hint && <Text style={styles.hint}>{hint}</Text>}
    </View>
  );
}

export function FieldRow({ children }: { children: React.ReactNode }) {
  return <View style={styles.fieldRow}>{children}</View>;
}

export function PrimaryButton({
  title,
  onPress,
  disabled,
  tone = "accent",
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
  tone?: "accent" | "navy" | "danger";
}) {
  const bg = tone === "navy" ? colors.navy : tone === "danger" ? colors.danger : colors.teal;
  return (
    <Pressable
      style={({ pressed }) => [styles.btn, { backgroundColor: bg }, pressed && styles.btnPressed, disabled && styles.btnDisabled]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
    >
      <Text style={styles.btnText}>{title}</Text>
    </Pressable>
  );
}

export function GhostButton({ title, onPress, disabled }: { title: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      style={({ pressed }) => [styles.ghost, pressed && styles.ghostPressed, disabled && styles.btnDisabled]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
    >
      <Text style={styles.ghostText}>{title}</Text>
    </Pressable>
  );
}

export function SectionNote({ children }: { children: React.ReactNode }) {
  return <Text style={styles.note}>{children}</Text>;
}

export function ErrorNote({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return (
    <View style={styles.errorBox}>
      <Text style={styles.errorText}>{children}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.appBg },
  flex: { flex: 1 },
  nav: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 15, paddingTop: 6, paddingBottom: 10 },
  back: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
    alignItems: "center",
    justifyContent: "center",
  },
  backPressed: { borderColor: colors.teal, opacity: 0.75 },
  navTitle: { fontFamily: fonts.displayBold, fontSize: text.title, color: colors.navy },
  body: { paddingHorizontal: 15, paddingBottom: 28 },
  footer: { paddingHorizontal: 15, paddingTop: 10, paddingBottom: 14, borderTopWidth: 1, borderTopColor: colors.line, backgroundColor: colors.appBg },

  field: { marginBottom: 13 },
  fieldRow: { flexDirection: "row", gap: 10 },
  label: { fontFamily: fonts.bodySemibold, fontSize: text.caption, letterSpacing: 0.6, textTransform: "uppercase", color: colors.muted, marginBottom: 5 },
  optional: { textTransform: "none", letterSpacing: 0, color: colors.muted2, fontFamily: fonts.bodyRegular },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 11,
    backgroundColor: colors.card,
    paddingHorizontal: 13,
    paddingVertical: Platform.OS === "ios" ? 12 : 9,
    fontFamily: fonts.bodyRegular,
    fontSize: text.body,
    color: colors.navy,
  },
  inputMultiline: { minHeight: 76, textAlignVertical: "top", paddingTop: 11 },
  hint: { marginTop: 4, fontFamily: fonts.bodyRegular, fontSize: text.caption, color: colors.muted2 },
  note: { fontFamily: fonts.bodyRegular, fontSize: text.caption, lineHeight: 17, color: colors.muted, marginTop: 10 },

  btn: { height: control.primary, borderRadius: 13, alignItems: "center", justifyContent: "center" },
  btnPressed: { opacity: 0.85 },
  btnDisabled: { opacity: 0.5 },
  btnText: { fontFamily: fonts.bodyBold, fontSize: text.body, color: "#fff" },
  ghost: {
    height: 48,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
  },
  ghostPressed: { borderColor: colors.teal, opacity: 0.85 },
  ghostText: { fontFamily: fonts.bodyBold, fontSize: text.body, color: colors.navy },

  errorBox: { backgroundColor: colors.dangerTint, borderWidth: 1, borderColor: colors.dangerLine, borderRadius: 10, padding: 10, marginBottom: 12 },
  errorText: { fontFamily: fonts.bodyMedium, fontSize: text.small, color: colors.dangerDark, lineHeight: 18 },
});
