const assert = require("node:assert/strict");
const test = require("node:test");
const { ComponentType } = require("discord.js");

const { buildUserEmbed } = require("../functions/user.js");

const profile = {
    username: "Example",
    groups: ["editor", "patroller"],
    profileUrl: "https://wiki.example/wiki/User:Example",
    contribsUrl: "https://wiki.example/wiki/Special:Contributions/Example",
    userTalkUrl: "https://wiki.example/wiki/User_talk:Example",
    blockUrl: "https://wiki.example/wiki/Special:Block/Example"
};

function card(profileOverrides, discordId) {
    return buildUserEmbed({ ...profile, ...profileOverrides }, {}, discordId).toJSON().components;
}

test("a linked Discord account shows its mention, avatar, and zero wiki edits", () => {
    const id = "123456789012345678";
    const avatarUrl = "https://media.example/avatar.png";
    const [section, row] = card({ avatarUrl, editCount: 0 }, id);
    assert.equal(section.type, ComponentType.Section);
    assert.equal(section.accessory.media.url, avatarUrl);
    assert.equal(section.components[0].content, `## <@${id}>\n-# editor & patroller`);
    const editLink = row.components.find(component => component.label === "0 edits");
    assert.ok(editLink);
    assert.equal(new URL(editLink.url).pathname, "/wiki/Special:Contributions/Example");
});

test("profile menus keep wiki actions first and normalize social handles", () => {
    const [heading, row] = card({
        socials: {
            "profile-twitter": " @example ",
            "profile-roblox": "Example+Name",
            "profile-youtube": "@example",
            "profile-github": "  "
        }
    });
    assert.equal(heading.type, ComponentType.TextDisplay);
    assert.match(heading.content, /^## \[@Example\]/);
    const overflow = row.components.at(-1);
    const [actions, socials] = overflow.groups;
    assert.deepEqual(actions.components.map(item => [item.label, item.url]), [
        ["User talk", profile.userTalkUrl],
        ["Block", profile.blockUrl]
    ]);
    assert.equal(socials.label, "Socials");
    assert.deepEqual(socials.components.map(item => [item.label, item.url]), [
        ["Twitter", "https://x.com/example"],
        ["Roblox", "https://www.roblox.com/users/profile?username=Example%2BName"],
        ["YouTube", "https://www.youtube.com/@example"]
    ]);
});

test("an unlinked profile with no edit count or valid socials omits those extras", () => {
    const [, row] = card({ socials: { "profile-twitter": " ", "profile-youtube": 42 } });
    const [profileLink, overflow] = row.components;
    assert.equal(row.components.length, 2);
    assert.equal(profileLink.label, "User:Example");
    assert.equal(overflow.groups.length, 1);
});

test("user profiles show registration date and relative account age when available", () => {
    const registrationTimestamp = 1_600_000_000;
    const [heading] = card({ registrationTimestamp });
    assert.match(heading.content, new RegExp(`<t:${registrationTimestamp}:D>`));
    assert.match(heading.content, new RegExp(`<t:${registrationTimestamp}:R>`));
});
