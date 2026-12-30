"use client";

import { useState, useSyncExternalStore, type SubmitEvent } from "react";
import { useRouter } from "next/navigation";
import { useAtom } from "jotai";
import { useTheme } from "next-themes";
import { ArrowUpIcon, PencilIcon, PlusIcon } from "@/components/common/contour";
import { toast } from "sonner";

import { BrandMark } from "@/components/common/logo";
import {
  SettingsGroup,
  SettingsPage,
  SettingsProfile,
  SettingsRow,
} from "@/components/settings/settings-section";
import { useUser } from "@/components/shell/app-shell";
import { THEMES, UserAvatar } from "@/components/shell/nav-user";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { preferencesAtom, type Preferences } from "@/lib/preferences";
import { cn, errorMessage } from "@/lib/utils";

const PREFERENCES: { key: keyof Preferences; title: string; description: string }[] = [
  {
    key: "completionSound",
    title: "Completion sound",
    description: "Play a chime when the agent finishes a task.",
  },
  {
    key: "completionNotification",
    title: "Browser notifications",
    description: "Notify me when a task finishes while I’m in another tab.",
  },
  { key: "reduceMotion", title: "Reduce motion", description: "Limit animations and transitions." },
];

const subscribe = () => () => {};

function Profile() {
  const router = useRouter();
  const user = useUser();
  const [name, setName] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const trimmed = name?.trim() ?? "";

  async function save(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!trimmed || trimmed === user.name || saving) {
      return;
    }
    setSaving(true);
    try {
      const { error } = await authClient.updateUser({ name: trimmed });
      if (error) {
        throw new Error(error.message || "Couldn't save your name");
      }
      toast.success("Name saved");
      setName(null);
      router.refresh();
    } catch (error) {
      toast.error(errorMessage(error, "Couldn't save your name"));
    } finally {
      setSaving(false);
    }
  }

  if (name !== null) {
    return (
      <form
        onSubmit={save}
        onKeyDown={(event) => !saving && event.key === "Escape" && setName(null)}
        className="flex items-center gap-2 border-b pb-6"
      >
        <UserAvatar user={user} className="size-12" />
        <Input
          aria-label="Display name"
          autoComplete="name"
          autoFocus
          required
          maxLength={80}
          value={name}
          disabled={saving}
          onChange={(event) => setName(event.target.value)}
          className="flex-1"
        />
        <Button type="button" variant="ghost" disabled={saving} onClick={() => setName(null)}>
          Cancel
        </Button>
        <Button type="submit" disabled={!trimmed || trimmed === user.name || saving}>
          {saving && <Spinner />}
          Save
        </Button>
      </form>
    );
  }

  return (
    <SettingsProfile
      media={<UserAvatar user={user} className="size-12" />}
      title={user.name}
      description={user.email}
    >
      <Button variant="outline" size="sm" onClick={() => setName(user.name)}>
        <PencilIcon />
        Edit name
      </Button>
    </SettingsProfile>
  );
}

/** A tiny drawing of the app in one theme; its colors come from that theme's tokens. */
function Miniature({ theme, className }: { theme: "light" | "dark"; className?: string }) {
  return (
    <span aria-hidden className={cn(theme, "flex h-full bg-background text-foreground", className)}>
      <span className="flex w-1/4 flex-col gap-1.5 bg-sidebar p-2">
        <BrandMark className="mb-1 size-2.5" />
        {[0, 1, 2, 3].map((line) => (
          <span key={line} className="h-1 rounded-full bg-sidebar-accent" />
        ))}
      </span>
      <span className="flex flex-1 flex-col items-center justify-center gap-2 p-2">
        <BrandMark className="size-3" />
        <span className="h-1 w-1/2 rounded-full bg-muted" />
        <span className="flex h-5 w-3/4 items-center justify-between rounded-md border bg-card px-1 text-muted-foreground">
          <PlusIcon className="size-2" />
          <span className="grid size-3 place-items-center rounded-full bg-primary text-primary-foreground">
            <ArrowUpIcon className="size-2" />
          </span>
        </span>
      </span>
    </span>
  );
}

function Appearance() {
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  return (
    <SettingsGroup title="Appearance">
      <RadioGroup
        aria-label="Appearance"
        value={mounted ? (theme ?? "system") : ""}
        onValueChange={(value) => setTheme(String(value))}
        className="grid-cols-3 gap-4 pt-2"
      >
        {THEMES.map(({ value, label }) => (
          <FieldLabel key={value} htmlFor={`theme-${value}`} className="overflow-hidden">
            <span className="relative block h-28 w-full overflow-hidden border-b">
              <Miniature theme={value === "system" ? "light" : value} />
              {value === "system" && (
                <Miniature theme="dark" className="absolute inset-0 [clip-path:inset(0_0_0_50%)]" />
              )}
            </span>
            <Field orientation="horizontal">
              <FieldTitle>{label}</FieldTitle>
              <RadioGroupItem id={`theme-${value}`} value={value} className="ml-auto" />
            </Field>
          </FieldLabel>
        ))}
      </RadioGroup>
    </SettingsGroup>
  );
}

function PreferenceSwitches() {
  const [preferences, setPreferences] = useAtom(preferencesAtom);

  async function setPreference(key: keyof Preferences, enabled: boolean) {
    if (key === "completionNotification" && enabled) {
      if (!("Notification" in window)) {
        return void toast.error("This browser doesn't support notifications");
      }
      if ((await Notification.requestPermission()) !== "granted") {
        return void toast.error("Allow notifications for this site in your browser settings first");
      }
    }
    setPreferences({ [key]: enabled });
  }

  return (
    <SettingsGroup title="Preferences">
      {PREFERENCES.map(({ key, title, description }) => {
        const id = `preference-${key}`;
        return (
          <SettingsRow key={key} htmlFor={id} title={title} description={description}>
            <Switch
              id={id}
              checked={preferences[key]}
              onCheckedChange={(checked) => void setPreference(key, checked)}
            />
          </SettingsRow>
        );
      })}
    </SettingsGroup>
  );
}

export function GeneralSettings() {
  return (
    <SettingsPage title="General">
      <Profile />
      <Appearance />
      <PreferenceSwitches />
    </SettingsPage>
  );
}
