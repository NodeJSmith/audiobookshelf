const { expect } = require('chai')
const sinon = require('sinon')
const Database = require('../../../server/Database')
const PlaybackSessionManager = require('../../../server/managers/PlaybackSessionManager')
const PlaybackSession = require('../../../server/objects/PlaybackSession')
const { PlayMethod } = require('../../../server/utils/constants')

const HOUR_MS = 1000 * 60 * 60

function savedSession(overrides = {}) {
  return new PlaybackSession({
    id: 'session-1',
    userId: 'user-1',
    libraryItemId: 'item-1',
    bookId: 'book-1',
    mediaType: 'book',
    displayTitle: 'Book',
    playMethod: PlayMethod.DIRECTPLAY,
    deviceInfo: { id: 'device-1' },
    currentTime: 100,
    timeListening: 60,
    startedAt: Date.now() - HOUR_MS,
    updatedAt: Date.now() - 60 * 1000,
    ...overrides
  })
}

describe('PlaybackSessionManager', () => {
  let manager
  let getPlaybackSession
  let libraryItem
  let newerSessionCount

  beforeEach(() => {
    global.MetadataPath = '/tmp/abs-test-metadata'
    manager = new PlaybackSessionManager()
    getPlaybackSession = sinon.stub(Database, 'getPlaybackSession')
    libraryItem = {
      getTrackList: sinon.stub().returns([{ index: 1, metadata: { path: '/books/book.m4b' } }]),
      media: { getChapters: sinon.stub().returns([{ id: 0, start: 0, end: 10, title: 'One' }]) }
    }
    sinon.stub(Database, 'libraryItemModel').get(() => ({ getExpandedById: sinon.stub().resolves(libraryItem) }))
    newerSessionCount = sinon.stub().resolves(0)
    sinon.stub(Database, 'playbackSessionModel').get(() => ({ count: newerSessionCount }))
  })

  afterEach(() => {
    sinon.restore()
  })

  describe('getOrRestoreSession', () => {
    it('returns an open session without reading the database', async () => {
      const open = savedSession()
      manager.sessions.push(open)

      expect(await manager.getOrRestoreSession('session-1')).to.equal(open)
      expect(getPlaybackSession.called).to.be.false
    })

    it('restores a saved direct play session with its tracks and chapters', async () => {
      getPlaybackSession.resolves(savedSession())

      const session = await manager.getOrRestoreSession('session-1')

      expect(session.id).to.equal('session-1')
      expect(session.audioTracks).to.have.length(1)
      expect(session.chapters).to.have.length(1)
      expect(session.lastSave).to.be.greaterThan(0)
      expect(manager.sessions).to.deep.equal([session])
    })

    it('shares one restore between concurrent requests', async () => {
      getPlaybackSession.resolves(savedSession())

      const [a, b] = await Promise.all([manager.getOrRestoreSession('session-1'), manager.getOrRestoreSession('session-1')])

      expect(a).to.equal(b)
      expect(getPlaybackSession.calledOnce).to.be.true
      expect(manager.sessions).to.have.length(1)
    })

    it('returns null for a session that was never saved', async () => {
      getPlaybackSession.resolves(null)

      expect(await manager.getOrRestoreSession('session-1')).to.be.null
    })

    it('does not restore a transcode session', async () => {
      getPlaybackSession.resolves(savedSession({ playMethod: PlayMethod.TRANSCODE }))

      expect(await manager.getOrRestoreSession('session-1')).to.be.null
      expect(manager.sessions).to.be.empty
    })

    it('does not restore a session synced from local playback', async () => {
      getPlaybackSession.resolves(savedSession({ playMethod: PlayMethod.LOCAL }))

      expect(await manager.getOrRestoreSession('session-1')).to.be.null
    })

    it('does not restore a stale session', async () => {
      getPlaybackSession.resolves(savedSession({ updatedAt: Date.now() - 37 * HOUR_MS }))

      expect(await manager.getOrRestoreSession('session-1')).to.be.null
    })

    it('does not restore a session replaced by a newer one on the same device', async () => {
      manager.sessions.push(savedSession({ id: 'session-2' }))
      getPlaybackSession.resolves(savedSession())

      expect(await manager.getOrRestoreSession('session-1')).to.be.null
      expect(manager.sessions).to.have.length(1)
    })

    it('does not restore a session saved before a newer one on the same device', async () => {
      newerSessionCount.resolves(1)
      getPlaybackSession.resolves(savedSession())

      expect(await manager.getOrRestoreSession('session-1')).to.be.null
      expect(newerSessionCount.firstCall.args[0].where).to.include({ userId: 'user-1', deviceId: 'device-1' })
    })

    it('does not restore a session closed since the server started', async () => {
      const open = savedSession()
      manager.sessions.push(open)
      await manager.removeSession(open.id)
      getPlaybackSession.resolves(savedSession())

      expect(await manager.getOrRestoreSession('session-1')).to.be.null
      expect(getPlaybackSession.called).to.be.false
    })

    it('returns null when the database lookup fails', async () => {
      getPlaybackSession.rejects(new Error('database is locked'))

      expect(await manager.getOrRestoreSession('session-1')).to.be.null
    })

    it('returns null when the library item is gone', async () => {
      libraryItem = null
      getPlaybackSession.resolves(savedSession())

      expect(await manager.getOrRestoreSession('session-1')).to.be.null
    })
  })
})
