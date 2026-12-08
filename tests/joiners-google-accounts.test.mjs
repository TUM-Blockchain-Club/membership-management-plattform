import assert from 'node:assert/strict'
import { createVerify, generateKeyPairSync } from 'node:crypto'
import test from 'node:test'

import { loadProvisioningModule } from './access-provisioning/contract.helper.mjs'

const clientMod = loadProvisioningModule(
  'adapters/google-workspace/client.ts',
)
const secretsMod = loadProvisioningModule('secrets.ts')
const googleAccountsMod = loadProvisioningModule(
  'lib/server/joiners/googleAccounts.ts',
  {
    'lib/server/access-provisioning/adapters/google-workspace/client.ts':
      clientMod,
  },
)

const {
  DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL,
  DEFAULT_GOOGLE_OAUTH_TOKEN_URL,
  DEFAULT_GOOGLE_WORKSPACE_SCOPES,
  GOOGLE_JWT_BEARER_GRANT_TYPE,
  GoogleWorkspaceApiError,
} = clientMod
const { createInMemorySecretProvider } = secretsMod
const {
  GOOGLE_ACCOUNT_CREATION_SCOPES,
  GoogleAccountAlreadySignedInError,
  GoogleAccountOwnershipError,
  createGoogleAccountClient,
  formatJoinerMark,
  hasMatchingJoinerMark,
  isNeverSignedIn,
  resolveGoogleAccountCredentials,
} = googleAccountsMod

const { privateKey: TEST_PRIVATE_KEY, publicKey: TEST_PUBLIC_KEY } =
  generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  })

const TEST_CREDENTIALS = {
  serviceAccountEmail:
    'joiner-provisioner@example-project.iam.gserviceaccount.com',
  privateKey: TEST_PRIVATE_KEY,
  delegatedAdminEmail: 'it-admin@example.invalid',
}

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
  })
}

function verifyRs256Jwt(jwt, publicKeyPem) {
  const parts = jwt.split('.')
  assert.equal(parts.length, 3, 'JWT must have 3 dot-separated segments')
  const [encodedHeader, encodedPayload, signature] = parts
  const header = JSON.parse(
    Buffer.from(encodedHeader, 'base64url').toString('utf8'),
  )
  const payload = JSON.parse(
    Buffer.from(encodedPayload, 'base64url').toString('utf8'),
  )

  const verifier = createVerify('RSA-SHA256')
  verifier.update(`${encodedHeader}.${encodedPayload}`)
  verifier.end()
  const isValid = verifier.verify(publicKeyPem, signature, 'base64url')
  assert.equal(isValid, true, 'JWT RS256 signature must verify with public key')

  return { header, payload }
}

test('token exchange requests user creation + group readonly scopes while leaving client.ts scopes untouched', async () => {
  assert.deepEqual([...DEFAULT_GOOGLE_WORKSPACE_SCOPES], [
    'https://www.googleapis.com/auth/admin.directory.group.readonly',
    'https://www.googleapis.com/auth/admin.directory.group.member',
    'https://www.googleapis.com/auth/admin.directory.user.readonly',
  ])
  assert.equal(
    DEFAULT_GOOGLE_WORKSPACE_SCOPES.includes(
      'https://www.googleapis.com/auth/admin.directory.user',
    ),
    false,
  )
  assert.deepEqual([...GOOGLE_ACCOUNT_CREATION_SCOPES], [
    'https://www.googleapis.com/auth/admin.directory.user',
    'https://www.googleapis.com/auth/admin.directory.group.readonly',
  ])

  const requests = []
  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    requests.push({ method, url, init })
    if (method === 'POST' && url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
      return jsonResponse({ access_token: 'tok-scoped-1', expires_in: 3600 })
    }
    if (
      method === 'GET' &&
      url ===
        `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/groups/${encodeURIComponent('members@tum-blockchain.com')}`
    ) {
      return jsonResponse({ email: 'members@tum-blockchain.com' })
    }
    throw new Error(`Unexpected request: ${method} ${url}`)
  }

  const client = createGoogleAccountClient(TEST_CREDENTIALS, {
    fetchFn,
    now: () => 1_780_000_000_000,
  })

  const exists = await client.groupExists('members@tum-blockchain.com')
  assert.equal(exists, true)

  // Second call should reuse the cached access token without another token exchange.
  const existsAgain = await client.groupExists('members@tum-blockchain.com')
  assert.equal(existsAgain, true)

  const tokenCalls = requests.filter(
    (r) => r.url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL,
  )
  assert.equal(tokenCalls.length, 1)

  const form = new URLSearchParams(String(tokenCalls[0].init.body ?? ''))
  assert.equal(form.get('grant_type'), GOOGLE_JWT_BEARER_GRANT_TYPE)
  const assertion = form.get('assertion')
  assert.ok(assertion)

  const { header, payload } = verifyRs256Jwt(assertion, TEST_PUBLIC_KEY)
  assert.equal(header.alg, 'RS256')
  assert.equal(payload.iss, TEST_CREDENTIALS.serviceAccountEmail)
  assert.equal(payload.sub, TEST_CREDENTIALS.delegatedAdminEmail)
  assert.equal(payload.aud, DEFAULT_GOOGLE_OAUTH_TOKEN_URL)
  assert.equal(
    payload.scope,
    'https://www.googleapis.com/auth/admin.directory.user https://www.googleapis.com/auth/admin.directory.group.readonly',
  )
})

test('checkAddressAvailability distinguishes free, user, alias, and group', async () => {
  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    if (method === 'POST' && url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
      return jsonResponse({ access_token: 'tok-check', expires_in: 3600 })
    }
    if (method !== 'GET') {
      throw new Error(`Unexpected method ${method} for ${url}`)
    }

    if (
      url ===
      `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/users/${encodeURIComponent('ada.example@tum-blockchain.com')}`
    ) {
      return jsonResponse({
        id: 'u-1',
        primaryEmail: 'ada.example@tum-blockchain.com',
      })
    }
    if (
      url ===
      `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/users/${encodeURIComponent('alias.example@tum-blockchain.com')}`
    ) {
      return jsonResponse({
        id: 'u-2',
        primaryEmail: 'primary.example@tum-blockchain.com',
        aliases: ['alias.example@tum-blockchain.com'],
      })
    }
    if (url.startsWith(`${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/users/`)) {
      return jsonResponse(
        {
          error: {
            code: 404,
            message: 'Resource Not Found: userKey',
            errors: [{ reason: 'notFound', message: 'Resource Not Found' }],
          },
        },
        { status: 404 },
      )
    }

    if (
      url ===
      `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/groups/${encodeURIComponent('research@tum-blockchain.com')}`
    ) {
      return jsonResponse({
        id: 'g-1',
        email: 'research@tum-blockchain.com',
      })
    }
    if (url.startsWith(`${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/groups/`)) {
      return jsonResponse(
        {
          error: {
            code: 404,
            message: 'Resource Not Found: groupKey',
            errors: [{ reason: 'notFound', message: 'Resource Not Found' }],
          },
        },
        { status: 404 },
      )
    }

    throw new Error(`Unexpected URL: ${url}`)
  }

  const client = createGoogleAccountClient(TEST_CREDENTIALS, { fetchFn })

  const freeResult = await client.checkAddressAvailability(
    'New.Joiner@tum-blockchain.com',
  )
  assert.deepEqual(freeResult, { status: 'free' })

  const userResult = await client.checkAddressAvailability(
    'Ada.Example@tum-blockchain.com',
  )
  assert.equal(userResult.status, 'user')
  assert.equal(userResult.user.primaryEmail, 'ada.example@tum-blockchain.com')

  const aliasResult = await client.checkAddressAvailability(
    'alias.example@tum-blockchain.com',
  )
  assert.equal(aliasResult.status, 'alias')
  assert.equal(
    aliasResult.user.primaryEmail,
    'primary.example@tum-blockchain.com',
  )

  const groupResult = await client.checkAddressAvailability(
    'research@tum-blockchain.com',
  )
  assert.deepEqual(groupResult, { status: 'group' })
})

test('createUser sends POST /users with changePasswordAtNextLogin and tbc-joiner externalId mark', async () => {
  const requests = []
  const secretPassword = 'TempSecret!Password#99'

  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    requests.push({ method, url, init })
    if (method === 'POST' && url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
      return jsonResponse({ access_token: 'tok-create', expires_in: 3600 })
    }
    if (
      method === 'POST' &&
      url === `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/users`
    ) {
      const body = JSON.parse(String(init.body))
      return jsonResponse({
        id: 'u-42',
        primaryEmail: body.primaryEmail,
        name: body.name,
        changePasswordAtNextLogin: body.changePasswordAtNextLogin,
        externalIds: body.externalIds,
      })
    }
    throw new Error(`Unexpected request: ${method} ${url}`)
  }

  const client = createGoogleAccountClient(TEST_CREDENTIALS, { fetchFn })
  const created = await client.createUser({
    primaryEmail: 'Ada.Example@tum-blockchain.com',
    givenName: 'Ada',
    familyName: 'Example',
    password: secretPassword,
    memberId: 42,
    recoveryEmail: 'Ada.Personal@example.invalid',
  })

  const postUserCall = requests.find(
    (r) =>
      r.method === 'POST' &&
      r.url === `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/users`,
  )
  assert.ok(postUserCall)
  const sentBody = JSON.parse(String(postUserCall.init.body))
  assert.equal(sentBody.primaryEmail, 'ada.example@tum-blockchain.com')
  assert.deepEqual(sentBody.name, { givenName: 'Ada', familyName: 'Example' })
  assert.equal(sentBody.password, secretPassword)
  assert.equal(sentBody.changePasswordAtNextLogin, true)
  assert.deepEqual(sentBody.externalIds, [
    { value: 'tbc-joiner:42', type: 'organization' },
  ])
  assert.equal(sentBody.recoveryEmail, 'ada.personal@example.invalid')
  assert.equal(hasMatchingJoinerMark(created, 42), true)
})

test('createUser error messages never include password', async () => {
  const secretPassword = 'UltraSecret!Password#77'
  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    if (method === 'POST' && url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
      return jsonResponse({ access_token: 'tok-err', expires_in: 3600 })
    }
    if (
      method === 'POST' &&
      url === `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/users`
    ) {
      return jsonResponse(
        { error: { code: 409, message: 'Entity already exists.' } },
        { status: 409 },
      )
    }
    throw new Error(`Unexpected request: ${method} ${url}`)
  }

  const client = createGoogleAccountClient(TEST_CREDENTIALS, { fetchFn })
  await assert.rejects(
    () =>
      client.createUser({
        primaryEmail: 'ada.example@tum-blockchain.com',
        givenName: 'Ada',
        familyName: 'Example',
        password: secretPassword,
        memberId: 42,
      }),
    (err) => {
      assert.ok(err instanceof GoogleWorkspaceApiError)
      assert.equal(err.message.includes(secretPassword), false)
      return true
    },
  )
})

test('resetPasswordIfNeverSignedIn succeeds when mark matches and lastLoginTime is absent or 1970-01-01', async () => {
  for (const lastLoginTime of [undefined, '1970-01-01T00:00:00.000Z']) {
    const requests = []
    const newPassword = 'Reset!Password#12345'

    const fetchFn = async (url, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      requests.push({ method, url, init })
      if (method === 'POST' && url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
        return jsonResponse({ access_token: 'tok-reset', expires_in: 3600 })
      }
      if (
        method === 'GET' &&
        url ===
          `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/users/${encodeURIComponent('ada.example@tum-blockchain.com')}`
      ) {
        return jsonResponse({
          id: 'u-42',
          primaryEmail: 'ada.example@tum-blockchain.com',
          externalIds: [{ value: 'tbc-joiner:42', type: 'organization' }],
          ...(lastLoginTime !== undefined ? { lastLoginTime } : {}),
        })
      }
      if (
        method === 'PUT' &&
        url ===
          `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/users/${encodeURIComponent('ada.example@tum-blockchain.com')}`
      ) {
        const body = JSON.parse(String(init.body))
        return jsonResponse({
          id: 'u-42',
          primaryEmail: 'ada.example@tum-blockchain.com',
          changePasswordAtNextLogin: body.changePasswordAtNextLogin,
        })
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    }

    const client = createGoogleAccountClient(TEST_CREDENTIALS, { fetchFn })
    const updated = await client.resetPasswordIfNeverSignedIn({
      email: 'Ada.Example@tum-blockchain.com',
      memberId: 42,
      password: newPassword,
    })

    assert.equal(updated.changePasswordAtNextLogin, true)
    const putCalls = requests.filter((r) => r.method === 'PUT')
    assert.equal(putCalls.length, 1)
    assert.equal(
      putCalls[0].url,
      `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/users/${encodeURIComponent('ada.example@tum-blockchain.com')}`,
    )
    assert.deepEqual(JSON.parse(String(putCalls[0].init.body)), {
      password: newPassword,
      changePasswordAtNextLogin: true,
    })
  }
})

test('resetPasswordIfNeverSignedIn throws GoogleAccountOwnershipError and makes zero PUT calls when mark is missing or mismatched', async () => {
  for (const externalIds of [
    undefined,
    [],
    [{ value: 'tbc-joiner:99', type: 'organization' }],
  ]) {
    const requests = []
    const secretPassword = 'BlockedReset!Password#88'

    const fetchFn = async (url, init = {}) => {
      const method = (init.method ?? 'GET').toUpperCase()
      requests.push({ method, url, init })
      if (method === 'POST' && url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
        return jsonResponse({ access_token: 'tok-own', expires_in: 3600 })
      }
      if (
        method === 'GET' &&
        url ===
          `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/users/${encodeURIComponent('ada.example@tum-blockchain.com')}`
      ) {
        return jsonResponse({
          id: 'u-99',
          primaryEmail: 'ada.example@tum-blockchain.com',
          ...(externalIds !== undefined ? { externalIds } : {}),
        })
      }
      throw new Error(`Unexpected request: ${method} ${url}`)
    }

    const client = createGoogleAccountClient(TEST_CREDENTIALS, { fetchFn })
    await assert.rejects(
      () =>
        client.resetPasswordIfNeverSignedIn({
          email: 'ada.example@tum-blockchain.com',
          memberId: 42,
          password: secretPassword,
        }),
      (err) => {
        assert.ok(err instanceof GoogleAccountOwnershipError)
        assert.equal(err.message.includes(secretPassword), false)
        return true
      },
    )

    assert.equal(
      requests.filter((r) => r.method === 'PUT').length,
      0,
      'Must make zero PUT calls on ownership mismatch',
    )
  }
})

test('resetPasswordIfNeverSignedIn throws GoogleAccountAlreadySignedInError and makes zero PUT calls when lastLoginTime is set', async () => {
  const requests = []
  const secretPassword = 'BlockedSignedIn!Password#55'

  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    requests.push({ method, url, init })
    if (method === 'POST' && url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
      return jsonResponse({ access_token: 'tok-signedin', expires_in: 3600 })
    }
    if (
      method === 'GET' &&
      url ===
        `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/users/${encodeURIComponent('ada.example@tum-blockchain.com')}`
    ) {
      return jsonResponse({
        id: 'u-42',
        primaryEmail: 'ada.example@tum-blockchain.com',
        externalIds: [{ value: 'tbc-joiner:42', type: 'organization' }],
        lastLoginTime: '2027-04-12T09:00:00.000Z',
      })
    }
    throw new Error(`Unexpected request: ${method} ${url}`)
  }

  const client = createGoogleAccountClient(TEST_CREDENTIALS, { fetchFn })
  await assert.rejects(
    () =>
      client.resetPasswordIfNeverSignedIn({
        email: 'ada.example@tum-blockchain.com',
        memberId: 42,
        password: secretPassword,
      }),
    (err) => {
      assert.ok(err instanceof GoogleAccountAlreadySignedInError)
      assert.equal(err.message.includes(secretPassword), false)
      return true
    },
  )

  assert.equal(
    requests.filter((r) => r.method === 'PUT').length,
    0,
    'Must make zero PUT calls when user already signed in',
  )
})

test('GoogleAccountClient exposes no deleteUser, suspendUser, or removeUser methods', () => {
  const client = createGoogleAccountClient(TEST_CREDENTIALS, {
    fetchFn: async () => {
      throw new Error('should not fetch')
    },
  })

  assert.equal('deleteUser' in client, false)
  assert.equal('suspendUser' in client, false)
  assert.equal('removeUser' in client, false)
  assert.equal(client.deleteUser, undefined)
  assert.equal(client.suspendUser, undefined)
  assert.equal(client.removeUser, undefined)
  assert.deepEqual(Object.keys(client).sort(), [
    'checkAddressAvailability',
    'createUser',
    'groupExists',
    'resetPasswordIfNeverSignedIn',
  ])
})

test('groupExists returns true on 200, false on 404, and rethrows other errors', async () => {
  const fetchFn = async (url, init = {}) => {
    const method = (init.method ?? 'GET').toUpperCase()
    if (method === 'POST' && url === DEFAULT_GOOGLE_OAUTH_TOKEN_URL) {
      return jsonResponse({ access_token: 'tok-grp', expires_in: 3600 })
    }
    if (
      url ===
      `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/groups/${encodeURIComponent('members@tum-blockchain.com')}`
    ) {
      return jsonResponse({ email: 'members@tum-blockchain.com' })
    }
    if (
      url ===
      `${DEFAULT_GOOGLE_DIRECTORY_API_BASE_URL}/groups/${encodeURIComponent('missing@tum-blockchain.com')}`
    ) {
      return jsonResponse(
        { error: { code: 404, message: 'Group not found' } },
        { status: 404 },
      )
    }
    return jsonResponse(
      { error: { code: 503, message: 'Backend unavailable' } },
      { status: 503 },
    )
  }

  const client = createGoogleAccountClient(TEST_CREDENTIALS, { fetchFn })
  assert.equal(await client.groupExists('Members@tum-blockchain.com'), true)
  assert.equal(await client.groupExists('missing@tum-blockchain.com'), false)
  await assert.rejects(
    () => client.groupExists('broken@tum-blockchain.com'),
    (err) => err instanceof GoogleWorkspaceApiError && err.status === 503,
  )
})

test('helpers formatJoinerMark, hasMatchingJoinerMark, isNeverSignedIn, and resolveGoogleAccountCredentials', async () => {
  assert.equal(formatJoinerMark(42), 'tbc-joiner:42')
  assert.equal(isNeverSignedIn({}), true)
  assert.equal(
    isNeverSignedIn({ lastLoginTime: '1970-01-01T00:00:00.000Z' }),
    true,
  )
  assert.equal(
    isNeverSignedIn({ lastLoginTime: '2027-04-12T09:00:00.000Z' }),
    false,
  )
  assert.equal(
    hasMatchingJoinerMark(
      { externalIds: [{ value: 'tbc-joiner:42', type: 'organization' }] },
      42,
    ),
    true,
  )
  assert.equal(
    hasMatchingJoinerMark(
      { externalIds: [{ value: 'tbc-joiner:43', type: 'organization' }] },
      42,
    ),
    false,
  )

  const emptySecrets = createInMemorySecretProvider({})
  assert.equal(await resolveGoogleAccountCredentials(emptySecrets), null)

  const configuredSecrets = createInMemorySecretProvider({
    'google.service_account_email': TEST_CREDENTIALS.serviceAccountEmail,
    'google.service_account_private_key': TEST_CREDENTIALS.privateKey,
    'google.delegated_admin_email': TEST_CREDENTIALS.delegatedAdminEmail,
  })
  const resolved = await resolveGoogleAccountCredentials(configuredSecrets)
  assert.deepEqual(resolved, {
    credentials: TEST_CREDENTIALS,
    domain: 'tum-blockchain.com',
  })

  const customDomainSecrets = createInMemorySecretProvider({
    'google.service_account_email': TEST_CREDENTIALS.serviceAccountEmail,
    'google.service_account_private_key': TEST_CREDENTIALS.privateKey,
    'google.delegated_admin_email': TEST_CREDENTIALS.delegatedAdminEmail,
    'google.domain': 'Club.Example',
  })
  const resolvedCustom =
    await resolveGoogleAccountCredentials(customDomainSecrets)
  assert.equal(resolvedCustom?.domain, 'club.example')
})
