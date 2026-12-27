import React, { useState } from "react";
import { text } from "@/theme/type";
import { Text, View, StyleSheet } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { useAccount } from "@/utils/account";
import { useToast } from "@/components/Toast";
import { ErrorNote, Field, FieldRow, PrimaryButton, SectionNote, SettingsScreenFrame } from "@/components/SettingsForm";

/** Loose on purpose: international numbers vary wildly and a strict pattern
 *  rejects legitimate ones. This only catches obvious typos — too few
 *  digits to be any phone number at all. */
function phoneLooksWrong(phone: string): boolean {
  const digits = phone.replace(/\D/g, "");
  return digits.length > 0 && digits.length < 7;
}

export function PersonalDetailsScreen() {
  const navigation = useNavigation<any>();
  const { account, setDetails } = useAccount();
  const { showToast } = useToast();

  const [firstName, setFirstName] = useState(account?.firstName ?? "");
  const [lastName, setLastName] = useState(account?.lastName ?? "");
  const [phone, setPhone] = useState(account?.phone ?? "");
  const [city, setCity] = useState(account?.city ?? "");
  const [province, setProvince] = useState(account?.province ?? "");
  const [postal, setPostal] = useState(account?.postal ?? "");
  const [address, setAddress] = useState(account?.address ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    setError("");
    if (!firstName.trim()) return setError("First name can't be empty.");
    if (!lastName.trim()) return setError("Last name can't be empty.");
    if (phoneLooksWrong(phone)) return setError("That phone number looks too short — check it, or clear the field.");

    setSaving(true);
    try {
      await setDetails({ firstName, lastName, phone, city, province, postal, address });
      showToast("Personal details saved");
      navigation.goBack();
    } catch (e) {
      // Surfaced rather than swallowed: setDetails only updates local state
      // after the remote write succeeds, so a failure here means nothing was
      // saved anywhere and the customer needs to know that.
      setError("Couldn't save — check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsScreenFrame
      title="Personal details"
      onBack={() => navigation.goBack()}
      footer={<PrimaryButton title={saving ? "Saving…" : "Save changes"} onPress={save} disabled={saving} />}
    >
      <ErrorNote>{error}</ErrorNote>

      <FieldRow>
        <View style={styles.half}>
          <Field label="First name" value={firstName} onChangeText={setFirstName} autoCapitalize="words" textContentType="givenName" />
        </View>
        <View style={styles.half}>
          <Field label="Last name" value={lastName} onChangeText={setLastName} autoCapitalize="words" textContentType="familyName" />
        </View>
      </FieldRow>

      {/* Email is the account key and the login identifier — changing it
          would orphan the profile document and every invoice keyed to it,
          so it is shown for reference and not editable here. */}
      <View style={styles.field}>
        <Text style={styles.label}>Email</Text>
        <View style={styles.readonly}>
          <Text style={styles.readonlyText}>{account?.email ?? ""}</Text>
        </View>
        <Text style={styles.hint}>Your email is your sign-in ID and can't be changed here.</Text>
      </View>

      <Field
        label="Phone number"
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        textContentType="telephoneNumber"
        placeholder="+1 416 555 0134"
      />

      <FieldRow>
        <View style={styles.half}>
          <Field label="City" value={city} onChangeText={setCity} autoCapitalize="words" />
        </View>
        <View style={styles.half}>
          <Field label="Province" value={province} onChangeText={setProvince} autoCapitalize="words" placeholder="Ontario" />
        </View>
      </FieldRow>

      <FieldRow>
        <View style={styles.half}>
          {/* Country lives on the Profile screen's Country/Region row, which
              also switches currency and tax rules — duplicating it as a free
              text field here would let the two disagree. */}
          <View style={styles.field}>
            <Text style={styles.label}>Country</Text>
            <View style={styles.readonly}>
              <Text style={styles.readonlyText}>{account?.country ?? "—"}</Text>
            </View>
          </View>
        </View>
        <View style={styles.half}>
          <Field label="Postal code" value={postal} onChangeText={setPostal} autoCapitalize="characters" placeholder="M5X 1E2" />
        </View>
      </FieldRow>

      <Field
        label="Complete address"
        optional
        value={address}
        onChangeText={setAddress}
        multiline
        placeholder="Street, unit, building…"
        hint="Only used on your own invoice records. Merchants never see it."
      />

      <SectionNote>
        Change Country/Region from the Profile screen — it also sets your currency and tax rules.
      </SectionNote>
    </SettingsScreenFrame>
  );
}

const styles = StyleSheet.create({
  half: { flex: 1 },
  field: { marginBottom: 13 },
  label: {
    fontFamily: fonts.bodySemibold,
    fontSize: text.caption,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: colors.muted,
    marginBottom: 5,
  },
  readonly: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 11,
    backgroundColor: colors.appBg,
    paddingHorizontal: 13,
    paddingVertical: 12,
  },
  readonlyText: { fontFamily: fonts.bodyRegular, fontSize: text.body, color: colors.muted },
  hint: { marginTop: 4, fontFamily: fonts.bodyRegular, fontSize: text.caption, color: colors.muted2 },
});
