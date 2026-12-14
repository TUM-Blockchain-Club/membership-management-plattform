# Board tool permissions

Event administration accepts board members and special-access users in both the
dashboard and the server API, using the trusted member row rather than editable
authentication metadata.

NFT administration uses `canManageNftRequests` in both dashboard initialization
and every guarded NFT administration API route. The active President, Vice
President, and IT & Development board members can approve and publish a
reviewed NFT request in one action. Active IT & Development board members
can also transfer, sync lifecycle status, and revoke. NFT data and storage
operations run through the server after the authorization check.

The dashboard exposes one effective board-tool permission. Attendance controls,
member creation, event editing, and event participant controls consume it instead
of deriving privileges from the raw member role. Normal Member View disables
these controls, alongside the existing newsletter, analytics and NFT visibility
rules. It previews the member interface; it does not revoke the user's real
server permissions.

`tests/board-permissions.test.ts` renders the actual routes and exercises the
actual event/NFT API guards with mocked authentication and database I/O. NFT
cases cover the President, Vice President, multiple active IT board members,
and members without access. Other board controls retain their existing tests.
Tests do not create events, review requests, or execute blockchain transactions.
