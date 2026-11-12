// The Source extension name of what a person says through the server (`say`, `deliver`); no messenger is registered
// for it. Was "operator" before 03's migration (01, answer 3; the person is the user, ticket 12 finishes the rename);
// the stored id is rewritten once, by the core's migrate-identity.ts, which is check:deps B11's one allowed file for
// the literal "operator".
export const SOURCE_EXTENSION = "user";
export const SOURCE_HOME_THREAD = "user:home";
