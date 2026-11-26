// Firebase web config for the minera-alpfa project.
// These values identify the project to Google; they are not secrets and are
// meant to ship in browser code. Access is controlled by firestore.rules and
// by the server routes in /api, which hold the only private key.
export const firebaseConfig = {
  apiKey: 'AIzaSyDolEkws-sAEt8iN_O_XWBN3RyXA9DvOa8',
  authDomain: 'minera-alpfa.firebaseapp.com',
  projectId: 'minera-alpfa',
  storageBucket: 'minera-alpfa.firebasestorage.app',
  messagingSenderId: '451831051809',
  appId: '1:451831051809:web:83995c9cba7a85a5801560',
};

// App Check (Fraud Defense / reCAPTCHA Enterprise) site key. Public by design, like the config above.
export const APP_CHECK_SITE_KEY = '6Ldsrh8uAAAAAEW3Rpc_58GGZC49cIevYmpvQJ7h';

// Must match the version the tests run against (data-admin/package.json).
export const SDK = 'https://www.gstatic.com/firebasejs/13.0.0';
