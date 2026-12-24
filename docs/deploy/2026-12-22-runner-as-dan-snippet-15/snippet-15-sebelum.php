add_action('template_redirect', function () {
    error_log('==============================');
    error_log('TEMPLATE_REDIRECT FIRED');
    error_log('REQUEST_URI: ' . $_SERVER['REQUEST_URI']);
    error_log('IS_LOGGED_IN: ' . (is_user_logged_in() ? 'YES' : 'NO'));
    if (!is_user_logged_in()) {
        error_log('EXIT: User not logged in');
        return;
    }
    $path = trim(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH), '/');
    error_log('PARSED PATH: ' . $path);
    if ($path !== 'login') {
        error_log('EXIT: Path is not login');
        return;
    }
    $user = wp_get_current_user();
    // Kalau punya role 'customer' tapi belum punya 'kiviCare_patient', tambah role
	if (in_array('customer', $user->roles) && !in_array('kiviCare_patient', $user->roles)) {

		$user->add_role('kiviCare_patient');

		// Reload user biar roles fresh dari DB
		$user = new WP_User($user->ID);

		// Kalau role berhasil masuk, baru hapus customer
		if (in_array('kiviCare_patient', $user->roles)) {
			$user->remove_role('customer');
		}
	}
    $roles = (array) $user->roles;
    error_log('USER ID: ' . $user->ID);
    error_log('ROLES: ' . implode(',', $roles));
    $role_slug_map = [
        'administrator'         => 'kivicare-administrator-dashboard',
        'kiviCare_clinic_admin' => 'kivicare-clinic_admin-dashboard',
        'kiviCare_doctor'       => 'kivicare-doctor-dashboard',
        'kiviCare_receptionist' => 'kivicare-receptionist-dashboard',
        'kiviCare_patient'      => 'kivicare-patient-dashboard',
        'customer'              => 'kivicare-patient-dashboard',
    ];
    $matched = false;
    foreach ($role_slug_map as $role => $slug) {
        error_log("Checking role: $role");
        if (in_array($role, $roles)) {
            $matched = true;
            $url = home_url('/' . $slug . '/');
            error_log("MATCHED ROLE: $role");
            error_log("REDIRECT TO: $url");
            wp_safe_redirect($url);
            exit;
        }
    }
    if (!$matched) {
        error_log('NO ROLE MATCHED');
    }
}, 1);

// Redirect tambahan ketika akses ?page_id=39
add_action('template_redirect', function () {
    error_log('==============================');
    error_log('TEMPLATE_REDIRECT (PAGE_ID CHECK)');
    error_log('REQUEST_URI: ' . $_SERVER['REQUEST_URI']);
    error_log('IS_LOGGED_IN: ' . (is_user_logged_in() ? 'YES' : 'NO'));
    if (!is_user_logged_in()) {
        error_log('EXIT: User not logged in');
        return;
    }
    if (!isset($_GET['page_id'])) {
        error_log('EXIT: No page_id param');
        return;
    }
    $page_id = intval($_GET['page_id']);
    error_log('PAGE_ID: ' . $page_id);
    if ($page_id !== 39) {
        error_log('EXIT: page_id is not 39');
        return;
    }
    $user = wp_get_current_user();
    // Samakan logika add_role seperti block pertama
    if (in_array('customer', $user->roles) && !in_array('kiviCare_patient', $user->roles)) {
        $user->add_role('kiviCare_patient');
    }
    $roles = (array) $user->roles;
    error_log('USER ID: ' . $user->ID);
    error_log('ROLES: ' . implode(',', $roles));
    $role_slug_map = [
        'administrator'         => 'kivicare-admin-dashboard',
        'kiviCare_clinic_admin' => 'kivicare-clinic-admin-dashboard',
        'kiviCare_doctor'       => 'kivicare-doctor-dashboard',
        'kiviCare_receptionist' => 'kivicare-receptionist-dashboard',
        'kiviCare_patient'      => 'kivicare-patient-dashboard',
        'customer'              => 'kivicare-patient-dashboard',
    ];
    foreach ($role_slug_map as $role => $slug) {
        error_log("Checking role: $role");
        if (in_array($role, $roles)) {
            $url = home_url('/' . $slug . '/');
            error_log("MATCHED ROLE: $role");
            error_log("REDIRECT TO: $url");
            wp_safe_redirect($url);
            exit;
        }
    }
    error_log('NO ROLE MATCHED');
}, 1);