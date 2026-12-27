import type { Metadata } from "next";
import { Settings } from "../../frontend/settings";

export const metadata: Metadata = {
  title: "Settings · Twiggy Genie",
  description: "Choose your profile avatar and ordering preferences.",
};

export default function SettingsPage() {
  return <Settings />;
}
