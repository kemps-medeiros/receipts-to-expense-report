# Google setup (one time)

The workflows read e-mail from Gmail and write to Google Sheets. Both go through an OAuth client in a Google Cloud project of your own. You do this once; after it, the setup is the 3 commands in the README.

Use a Gmail account created only for this demo, not your personal or work account. The same account owns the Cloud project, the spreadsheet copy and the inbox the workflows read.

What you end up with:

| Where | What |
| --- | --- |
| Google Cloud | a project with the Gmail, Google Sheets and Google Drive APIs on, an OAuth app in Testing mode, and a Web OAuth client |
| Google Drive | your copy of the template spreadsheet |
| `.env` | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_SHEET_ID` |
| n8n | the `Gmail (demo)` and `Google Sheets (demo)` credentials, signed in |

Steps 1 to 5 come before `npm run setup`; step 6 comes after it.

## 1. Create a Cloud project

Sign in to [console.cloud.google.com](https://console.cloud.google.com) with the demo account and create a project (any name; `receipts-demo` here). If the project picker hangs, use **IAM & Admin > Manage resources > Create project** instead.

![Project dashboard](assets/setup-google/project.png)

## 2. Turn on the APIs

**APIs & Services > Library**: enable **Gmail API**, **Google Sheets API** and **Google Drive API**. The n8n Sheets credential asks for the Drive API as well.

![Enabled APIs](assets/setup-google/apis.png)

## 3. Configure the OAuth app

**Google Auth Platform** (the old "OAuth consent screen"): fill in the app name and support e-mail, choose **External**, and leave the app in **Testing**. Under **Audience > Test users**, add the demo Gmail account. Only test users can sign in to an app in Testing.

![Audience: External, Testing, one test user](assets/setup-google/audience-test-users.png)

## 4. Create the OAuth client

**Clients > Create client**:

- Application type: **Web application**
- Name: anything (`n8n-local` here)
- Authorized redirect URI: `http://localhost:5678/rest/oauth2-credential/callback`

Copy the client ID and secret into `.env` as `GOOGLE_OAUTH_CLIENT_ID` and `GOOGLE_OAUTH_CLIENT_SECRET`.

![OAuth client](assets/setup-google/oauth-client.png)

Google warns that a new client can take from 5 minutes to a few hours to work. If the sign-in in step 6 fails right away with `redirect_uri_mismatch` or `invalid_client`, wait and try again before changing the client.

## 5. Copy the template spreadsheet

Signed in with the demo account, open the [template spreadsheet](https://docs.google.com/spreadsheets/d/1VLHGsycuXW3MtcCF5gh4F0xOBSFHvTU219veROaezh4/edit?usp=sharing) and choose **File > Make a copy**. The copy has the four tabs (`Trips`, `Review`, `Expense report`, `Summary`), the three demo trips in `Trips`, the headers, the review checkboxes, the amber highlight for low scores and the summary formulas.

![Make a copy](assets/setup-google/sheet-copy.png)

Put the copy's ID in `.env` as `GOOGLE_SHEET_ID`: it is the part of the URL between `/d/` and `/edit`. Do not rename the tabs or the headers: the workflows write by header name.

## 6. Sign in the two Google credentials in n8n

Now run `cp .env.example .env` (if you have not yet), `docker compose up -d` and `npm run setup`, as in the README. The setup creates the two Google credentials with your client ID and secret, and prints one link for each:

```
  Gmail (demo): http://localhost:5678/home/credentials/...
  Google Sheets (demo): http://localhost:5678/home/credentials/...
```

Open each link, click **Sign in with Google** and pick the demo account. Because the app is yours and in Testing, Google shows "Google hasn't verified this app": click **Continue**, then allow the access asked for.

![Unverified app warning](assets/setup-google/unverified-app.png)

The credential then shows **Account connected**. Do not edit the client ID or secret here; they come from `.env`.

![Gmail credential connected](assets/setup-google/n8n-gmail.png)

![Google Sheets credential connected](assets/setup-google/n8n-sheets.png)

Both credentials are listed under **Credentials**:

![Credentials list](assets/setup-google/n8n-credentials.png)

Running `npm run setup` again keeps both sign-ins.

## The sign-in lasts 7 days

An OAuth app in Testing gets a refresh token that expires 7 days after the first sign-in. Measured in this project: right after the first sign-in, both credentials stored `refresh_token_expires_in: 604799` (seconds, as sent by Google). After the 7 days, the Gmail and Sheets steps fail with an authorization error.

Signing in again does not restart the 7 days. Here, **Switch account** with the same account about 8.7 hours after the first sign-in gave a new refresh token with `refresh_token_expires_in: 573465`: the count still runs from the first sign-in.

So do the first sign-in close to when you will use the demo, and plan any recording or live demo inside those 7 days.
