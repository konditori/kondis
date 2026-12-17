import { describe, expect, it } from "vitest";

import {
  describeScopes,
  isIpRange,
  type PermissionGroup,
} from "#lib/permissions.ts";

const catalog: PermissionGroup[] = [
  {
    id: "activities",
    resources: [
      {
        id: "activities",
        levels: {
          read: "activities:read",
          edit: "activities:write",
          delete: "activities:delete",
        },
      },
      { id: "location", levels: { read: "location:read" } },
    ],
  },
];

describe("describeScopes", () => {
  it("lists one line per resource, in catalog and level order", () => {
    expect(
      describeScopes(
        ["location:read", "activities:delete", "activities:read"],
        catalog,
      ),
    ).toEqual(["Activities: Read, Delete", "GPS tracks: Read"]);
  });

  it("keeps scopes the catalog doesn't know", () => {
    expect(describeScopes(["future:read"], catalog)).toEqual(["future:read"]);
  });
});

describe("isIpRange", () => {
  it.each([
    "203.0.113.7",
    "203.0.113.0/24",
    "0.0.0.0/0",
    "2001:db8::/32",
    "::1",
    "::ffff:192.0.2.1",
  ])("accepts %s", (value) => {
    expect(isIpRange(value)).toBe(true);
  });

  it.each([
    "",
    "203.0.113",
    "256.0.0.1",
    "01.2.3.4",
    "203.0.113.0/33",
    "2001:db8::/129",
    "1::2::3",
    "fe80::1%eth0",
    "example.com",
    "10.0.0.0/8/8",
  ])("refuses %j", (value) => {
    expect(isIpRange(value)).toBe(false);
  });
});
