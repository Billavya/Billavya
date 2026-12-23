import React from "react";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { HomeScreen } from "@/screens/HomeScreen";
import { InsightsScreen } from "@/screens/InsightsScreen";
import { SearchScreen } from "@/screens/SearchScreen";
import { SearchResultsScreen } from "@/screens/SearchResultsScreen";
import { FoldersScreen } from "@/screens/FoldersScreen";
import { ProfileScreen } from "@/screens/ProfileScreen";
import { PersonalDetailsScreen } from "@/screens/PersonalDetailsScreen";
import { LoyaltyCardsScreen } from "@/screens/LoyaltyCardsScreen";
import { ChangePasswordScreen } from "@/screens/ChangePasswordScreen";
import { ContactUsScreen } from "@/screens/ContactUsScreen";
import { FolderDetailScreen } from "@/screens/FolderDetailScreen";
import { ExclusiveDetailScreen } from "@/screens/ExclusiveDetailScreen";
import { LatestBillsScreen } from "@/screens/LatestBillsScreen";
import { CustomTabBar } from "@/navigation/CustomTabBar";

const Tab = createBottomTabNavigator();
const Stack = createNativeStackNavigator();

function TabsNavigator() {
  return (
    <Tab.Navigator screenOptions={{ headerShown: false }} tabBar={(props) => <CustomTabBar {...props} />}>
      <Tab.Screen name="Home" component={HomeScreen} />
      <Tab.Screen name="Insights" component={InsightsScreen} />
      <Tab.Screen name="Folders" component={FoldersScreen} />
      <Tab.Screen name="Profile" component={ProfileScreen} />
    </Tab.Navigator>
  );
}

export function RootNavigator() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="Tabs" component={TabsNavigator} />
      <Stack.Screen name="FolderDetail" component={FolderDetailScreen} />
      {/* Opened from the search box at the top of Home. It used to be a tab
          of its own; moving it here frees that slot on the bottom bar. */}
      <Stack.Screen name="Search" component={SearchScreen} />
      <Stack.Screen name="SearchResults" component={SearchResultsScreen} />
      <Stack.Screen name="ExclusiveDetail" component={ExclusiveDetailScreen} />
      <Stack.Screen name="LatestBills" component={LatestBillsScreen} />
      {/* Profile sub-screens. On the root stack rather than nested under the
          Profile tab so they push full-screen over the tab bar, the way the
          other detail screens above already do. */}
      <Stack.Screen name="PersonalDetails" component={PersonalDetailsScreen} />
      <Stack.Screen name="LoyaltyCards" component={LoyaltyCardsScreen} />
      <Stack.Screen name="ChangePassword" component={ChangePasswordScreen} />
      <Stack.Screen name="ContactUs" component={ContactUsScreen} />
    </Stack.Navigator>
  );
}
