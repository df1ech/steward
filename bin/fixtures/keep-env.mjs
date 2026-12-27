// The only STEWARD_* variables of the caller that reach a test: switches of the test run itself, never a path or a
// setting of an installation (#888).
export const KEEP_ENV = ['STEWARD_REQUIRE_BROWSER', 'STEWARD_TEST_INTERNET', 'STEWARD_TEST_SEARXNG', 'STEWARD_TEST_SSHD', 'STEWARD_SHOTS', 'STEWARD_SHOTS_DIR'];
