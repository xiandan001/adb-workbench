import java.lang.reflect.InvocationTargetException;

/** Invoked as the device's existing ADB shell principal, never as an installed APK. */
public final class VeyloWifiSavedConnect {
    private static final String SHELL_PACKAGE = "com.android.shell";

    public static void main(String[] args) {
        if (args.length != 1 || !args[0].matches("0|[1-9][0-9]{0,9}")) {
            exit("REJECTED", 65);
            return;
        }
        try {
            request(Integer.parseInt(args[0]));
            exit("REQUESTED", 0);
        } catch (InvocationTargetException ex) {
            boolean unavailable = ex.getCause() instanceof SecurityException;
            exit(unavailable ? "UNAVAILABLE" : "REJECTED", unavailable ? 69 : 65);
        } catch (ReflectiveOperationException | LinkageError | SecurityException ex) {
            exit("UNAVAILABLE", 69);
        } catch (RuntimeException ex) {
            exit("REJECTED", 65);
        }
    }

    private static void request(int networkId) throws ReflectiveOperationException {
        Class<?> binderType = Class.forName("android.os.IBinder");
        Class<?> services = Class.forName("android.os.ServiceManager");
        Object binder = services.getMethod("getService", String.class).invoke(null, "wifi");
        if (binder == null) throw new NoSuchMethodException();

        Class<?> wifi = Class.forName("android.net.wifi.IWifiManager");
        Class<?> stub = Class.forName("android.net.wifi.IWifiManager$Stub");
        Object manager = stub.getMethod("asInterface", binderType).invoke(null, binder);
        if (manager == null) throw new NoSuchMethodException();

        Class<?> config = Class.forName("android.net.wifi.WifiConfiguration");
        Class<?> listener = Class.forName("android.net.wifi.IActionListener");
        Class<?> bundle = Class.forName("android.os.Bundle");
        // The NULL configuration selects a specific saved ID, never reading or updating credentials.
        // Only signature lookup falls back. Once a method dispatches, do not try another overload.
        try {
            wifi.getMethod("connect", config, int.class, listener, String.class, bundle)
                .invoke(manager, null, networkId, null, SHELL_PACKAGE, bundle.getConstructor().newInstance());
            return;
        } catch (NoSuchMethodException absent) { /* Earlier release */ }
        try {
            wifi.getMethod("connect", config, int.class, listener, String.class)
                .invoke(manager, null, networkId, null, SHELL_PACKAGE);
            return;
        } catch (NoSuchMethodException absent) { /* Earlier release */ }
        try {
            wifi.getMethod("connect", config, int.class, listener)
                .invoke(manager, null, networkId, null);
            return;
        } catch (NoSuchMethodException absent) { /* Android 11 variant */ }
        wifi.getMethod("connect", config, int.class, binderType, listener, int.class)
            .invoke(manager, null, networkId, null, null, 0);
    }

    private static void exit(String status, int code) {
        System.out.println("VEYLO_WIFI_SAVED_" + status);
        System.exit(code);
    }
}
