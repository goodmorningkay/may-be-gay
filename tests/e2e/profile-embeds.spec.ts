import { randomBytes, randomUUID } from 'node:crypto'
import {
    account,
    app,
    editorSection,
    expect,
    publish,
    saved,
    state,
    test,
} from './helpers'

const lastFm = {
    title: 'last.fm',
    url: 'https://www.last.fm/es/user/Petra1999',
}
const spotify = {
    title: 'Favourite track',
    url: 'https://open.spotify.com/intl-de/track/7GhIk7Il098yCjg4BQjzvb?si=share-id',
    frame: 'https://open.spotify.com/embed/track/7GhIk7Il098yCjg4BQjzvb',
    provider: 'Spotify',
    loadName: 'Load Spotify embed',
}
const spotifyFrameSelector = `iframe[title="${spotify.title} (${spotify.provider})"]`
const artwork = 'https://lastfm.freetls.fastly.net/i/u/300x300/abcd.png'
const nowPlaying = {
    title: 'Last.fm fixture',
    artist: 'Example artist',
    album: '',
    url: 'https://www.last.fm/music/Artist/_/Track',
    artworkUrl: artwork,
    loved: false,
}

test('saves and publishes ordered Last.fm and Spotify embeds in Stacked and Split layouts', async ({
    page,
    context,
    expectedErrors,
}) => {
    expectedErrors.push(
        /^Console: Failed to load resource: the server responded with a status of 404.*\[https:\/\/app\.may-be\.localhost\/api\/profile\]$/
    )
    await context.route(artwork, (route) =>
        route.fulfill({
            contentType: 'image/png',
            body: Buffer.from(
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKM0AAAAASUVORK5CYII=',
                'base64'
            ),
        })
    )
    await context.route(spotify.frame, async (route) => {
        expect(await route.request().headerValue('referer')).toBeNull()
        await route.fulfill({
            contentType: 'text/html',
            body: '<p>Spotify fixture</p>',
        })
    })
    const owner = await account(
        page,
        `review-embeds-${randomBytes(3).toString('hex')}`
    )
    const initial = await state(context)
    const links = Array.from({ length: 5 }, (_, index) => ({
        id: randomUUID(),
        label: `Link ${index + 1}`,
        url: `https://example.com/page-${index + 1}`,
        visible: true,
    }))
    const seeded = await context.request.put(`${app}/api/profile`, {
        headers: { origin: app, 'x-editor-profile': initial.profileId },
        data: {
            expectedVersion: initial.editVersion,
            document: {
                ...initial.document,
                links,
                theme: {
                    ...initial.document.theme,
                    preset: 'midnight',
                    colors: { surface: '#181026', accent: '#333333' },
                },
            },
        },
    })
    expect(seeded.status()).toBe(200)
    await page.reload()
    const live = page.frameLocator(
        'iframe[title^="Private local profile preview"]'
    )
    await editorSection(page, 'Embeds')
    for (const [index, embed] of [lastFm, spotify].entries()) {
        await page
            .getByRole('button', { name: 'Add embed', exact: true })
            .click()
        const fields = page.getByRole('group', {
            name: `Embed ${index + 1}`,
            exact: true,
        })
        const url = fields.getByLabel('Embed URL')
        await url.fill('https://example.com/unsupported')
        await expect(url).toHaveAttribute('aria-invalid', 'true')
        await expect(
            page.getByRole('button', { name: 'Publish page', exact: true })
        ).toBeDisabled()
        if (embed === lastFm) {
            await url.fill('https://www.last.fm/es/user/')
            await url.pressSequentially('Petra1999')
        } else {
            await url.fill(embed.url)
            await fields.getByLabel('Title', { exact: true }).fill(embed.title)
        }
        await saved(page)
    }
    await live
        .getByRole('heading', { name: lastFm.title })
        .scrollIntoViewIfNeeded()
    await expect(
        live.getByRole('link', { name: nowPlaying.title })
    ).toBeVisible()
    await expect(live.locator(`img[src="${artwork}"]`)).toBeVisible()
    const recentTracks = live.getByRole('link', { name: /^Previous track/ })
    await expect(recentTracks).toHaveCount(0)
    await page.getByLabel('Show album artwork').uncheck()
    const showRecent = page.getByLabel('Show last 3 played tracks')
    await showRecent.check()
    await expect(live.locator(`img[src="${artwork}"]`)).toHaveCount(0)
    await expect(recentTracks).toHaveCount(3)
    await showRecent.uncheck()
    await expect(recentTracks).toHaveCount(0)
    await expect(
        live.getByRole('link', { name: nowPlaying.title })
    ).toBeVisible()
    await showRecent.check()
    await page
        .getByRole('group', { name: 'Embed 2', exact: true })
        .getByRole('button', { name: 'Move up' })
        .click()
    await saved(page)
    expect((await state(context)).document.embeds).toEqual([
        expect.objectContaining({ title: spotify.title, url: spotify.url }),
        expect.objectContaining({
            url: lastFm.url,
            lastFm: { artwork: false, historyCount: 3 },
        }),
    ])

    await page.goto(`${app}/account`)
    await page.getByRole('link', { name: 'Edit profile' }).click()
    await expect(page).toHaveURL(`${app}/editor`)
    await expect(
        live.getByRole('list', { name: 'Profile embeds' }).getByRole('heading')
    ).toHaveText([spotify.title, lastFm.title])
    await live
        .getByRole('heading', { name: lastFm.title })
        .scrollIntoViewIfNeeded()
    await expect(
        live.getByRole('link', { name: nowPlaying.title })
    ).toBeVisible()
    await expect(live.locator(spotifyFrameSelector)).toHaveCount(0)

    await editorSection(page, 'Appearance')
    const surface = page.getByLabel('Pick surface colour', { exact: true })
    for (let update = 0; update < 30; update += 1) {
        await surface.fill(`#3018${update.toString(16).padStart(2, '0')}`)
    }
    await surface.fill('#301846')
    await expect(
        live
            .locator('li')
            .filter({ has: live.getByRole('heading', { name: lastFm.title }) })
    ).toHaveCSS('background-color', 'rgb(48, 24, 70)')
    await saved(page)

    const preview = await context.newPage()
    await preview.goto(`${app}/preview`)
    await preview
        .getByRole('heading', { name: lastFm.title })
        .scrollIntoViewIfNeeded()
    await expect(
        preview.getByRole('link', { name: /^Previous track/ })
    ).toHaveCount(3)
    await expect(preview.locator(spotifyFrameSelector)).toHaveCount(0)
    await preview
        .getByRole('button', { name: `${spotify.loadName}: ${spotify.title}` })
        .click()
    await expect(
        preview.frameLocator(spotifyFrameSelector).getByText('Spotify fixture')
    ).toBeVisible()

    await publish(page)
    const publicProfile = await context.newPage()
    await publicProfile.setViewportSize({ width: 1050, height: 850 })
    const publicUrl = `https://${owner.username}.may-be.localhost`
    await publicProfile.goto(publicUrl)
    for (const origin of [
        app,
        'https://lifecycle-a.may-be.localhost',
        'https://may-be.localhost',
    ]) {
        const direct = await context.request.get(
            `${origin}/api/now-playing?user=petra1999`
        )
        expect(direct.status()).toBe(404)
        expect(await direct.text()).not.toContain(nowPlaying.title)
    }
    const cards = publicProfile.getByRole('list', { name: 'Profile embeds' })
    const items = cards.locator(':scope > li')
    const profileHeader = publicProfile.locator('main header')
    const profileCard = profileHeader.locator('..')
    await expect(cards.getByRole('heading')).toHaveText([
        spotify.title,
        lastFm.title,
    ])
    await expect(
        publicProfile
            .getByRole('navigation', { name: 'Profile links' })
            .getByRole('link')
    ).toHaveCount(links.length)
    const stackedProfile = (await profileCard.boundingBox())!
    const first = (await items.nth(0).boundingBox())!
    const second = (await items.nth(1).boundingBox())!
    expect(first.x).toBe(stackedProfile.x)
    expect(first.width).toBe(stackedProfile.width)
    expect(first.y).toBeGreaterThan(stackedProfile.y + stackedProfile.height)
    expect(second.x).toBe(stackedProfile.x)
    expect(second.width).toBe(stackedProfile.width)
    expect(second.y).toBeGreaterThan(first.y + first.height)
    await publicProfile
        .getByRole('heading', { name: lastFm.title })
        .scrollIntoViewIfNeeded()
    await expect(
        publicProfile.getByRole('link', { name: nowPlaying.title })
    ).toBeVisible()
    await expect(
        publicProfile.getByRole('link', { name: /^Previous track/ })
    ).toHaveCount(3)
    const waveform = cards.locator('svg[aria-hidden="true"]')
    await expect(waveform).toHaveCount(1)
    await expect(waveform.locator('line')).toHaveCount(8)
    await expect(waveform.locator('..')).toHaveText(nowPlaying.artist)
    const firstBar = waveform.locator('line').first()
    await publicProfile.emulateMedia({ reducedMotion: 'no-preference' })
    await expect(firstBar).not.toHaveCSS('animation-name', 'none', {
        timeout: 8_000,
    })
    const initialTransform = await firstBar.evaluate(
        (line) => getComputedStyle(line).transform
    )
    await expect
        .poll(() =>
            firstBar.evaluate((line) => getComputedStyle(line).transform)
        )
        .not.toBe(initialTransform)
    await publicProfile.emulateMedia({ reducedMotion: 'reduce' })
    await expect(firstBar).toHaveCSS('animation-name', 'none')
    await expect(publicProfile.locator(spotifyFrameSelector)).toHaveCount(0)
    await publicProfile
        .getByRole('button', { name: `${spotify.loadName}: ${spotify.title}` })
        .click()

    const iframe = publicProfile.locator(spotifyFrameSelector)
    await expect(iframe).toHaveAttribute(
        'sandbox',
        'allow-scripts allow-same-origin'
    )
    await expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer')
    const content = iframe.contentFrame().getByText('Spotify fixture')
    await expect(content).toBeVisible()
    expect(await content.evaluate(() => self.origin)).toBe(
        new URL(spotify.frame).origin
    )
    const lastFmTitleLink = cards
        .getByRole('heading', { name: 'last.fm' })
        .getByRole('link')
    await expect(lastFmTitleLink).toHaveAttribute(
        'href',
        'https://www.last.fm/user/Petra1999'
    )
    await expect(lastFmTitleLink).toHaveCSS('color', 'rgb(242, 238, 229)')

    await editorSection(page, 'Appearance')
    await page.getByLabel('Layout', { exact: true }).selectOption('split')
    await publish(page)
    await publicProfile.reload()
    const left = (await items.nth(0).boundingBox())!
    const right = (await items.nth(1).boundingBox())!
    const splitProfile = (await profileCard.boundingBox())!
    const splitIdentity = (await profileHeader.boundingBox())!
    expect(splitProfile.height).toBeGreaterThan(splitIdentity.height)
    expect(left.x).toBe(splitProfile.x)
    expect(left.y).toBeGreaterThan(splitProfile.y + splitProfile.height)
    expect(right.x).toBeGreaterThan(left.x + left.width)
    expect(right.y).toBe(left.y)

    await publicProfile.setViewportSize({ width: 320, height: 700 })
    await expect
        .poll(() =>
            items.evaluateAll(([first, second]) => {
                const firstBox = first.getBoundingClientRect()
                const secondBox = second.getBoundingClientRect()
                return (
                    secondBox.x === firstBox.x &&
                    secondBox.top > firstBox.bottom
                )
            })
        )
        .toBe(true)

    await editorSection(page, 'Embeds')
    await page
        .getByRole('group', { name: 'Embed 1', exact: true })
        .getByRole('button', { name: 'Remove embed' })
        .click()
    await saved(page)
    await publicProfile.reload()
    await expect(cards.getByRole('heading')).toHaveText([
        spotify.title,
        lastFm.title,
    ])
    await publish(page)
    await publicProfile.reload()
    await expect(cards.getByRole('heading')).toHaveText([lastFm.title])
})
