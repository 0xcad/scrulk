import browser from "webextension-polyfill";
import { SHARE_DATA_CATEGORY } from "./model";

type SharePermissions = browser.Permissions.Permissions & { data_collection?: string[] };

const permission: SharePermissions = { data_collection: [SHARE_DATA_CATEGORY] };

export async function hasShareConsent(): Promise<boolean> {
  const permissions = await browser.permissions.getAll() as { data_collection?: string[] };
  return !permissions.data_collection || permissions.data_collection.includes(SHARE_DATA_CATEGORY);
}

export function requestShareConsent(): Promise<boolean> {
  return browser.permissions.request(permission);
}

export async function hasNativeShareConsent(): Promise<boolean> {
  return "data_collection" in await browser.permissions.getAll();
}
