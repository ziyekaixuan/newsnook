package com.aizeek.newsnook;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import android.app.Application;
import android.app.DownloadManager;
import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.PluginCall;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 33)
public class AppUpdateBridgeTest {
    @Test
    public void downloadsFullApkFromGitHubRelease() throws Exception {
        Application context = RuntimeEnvironment.getApplication();
        String fullUrl =
            "https://github.com/ziyekaixuan/newsnook/releases/download/v1.9.5/"
                + "newsnook-1.9.5-cloud-release.apk";
        JSObject options = new JSObject("{\"size\":32308608,\"versionCode\":10905013}");
        options.put("url", fullUrl);
        options.put("fileName", "newsnook-1.9.5-cloud-release.apk");
        options.put("sha256", "a".repeat(64));
        CountDownLatch finished = new CountDownLatch(1);
        long[] downloadId = new long[1];
        PluginCall call = new PluginCall(null, "AppUpdate", "test", "startDownload", options) {
            @Override public void resolve(JSObject result) {
                downloadId[0] = result.optLong("downloadId");
                finished.countDown();
            }
        };
        AppUpdatePlugin plugin = new AppUpdatePlugin() {
            @Override public Context getContext() { return context; }
            @Override public PermissionState getPermissionState(String alias) {
                return PermissionState.GRANTED;
            }
        };
        try {
            plugin.startDownload(call);
            assertTrue("Download should be enqueued", finished.await(10, TimeUnit.SECONDS));
            DownloadManager manager = context.getSystemService(DownloadManager.class);
            DownloadManager.Request request = Shadows.shadowOf(manager).getRequest(downloadId[0]);
            assertEquals(fullUrl, Shadows.shadowOf(request).getUri().toString());
        } finally {
            plugin.handleOnDestroy();
        }
    }

    @Test
    public void rejectsFormerCdnDownloadHost() {
        Application context = RuntimeEnvironment.getApplication();
        JSObject options = new JSObject();
        options.put("url", "https://news-update.aizeek.com/newsnook/stable/test.apk");
        options.put("fileName", "test.apk");
        String[] rejection = new String[1];
        PluginCall call = new PluginCall(null, "AppUpdate", "test", "startDownload", options) {
            @Override public void reject(String message) {
                rejection[0] = message;
            }
        };
        AppUpdatePlugin plugin = new AppUpdatePlugin() {
            @Override public Context getContext() { return context; }
            @Override public PermissionState getPermissionState(String alias) {
                return PermissionState.GRANTED;
            }
        };
        try {
            plugin.startDownload(call);
            assertEquals("不允许的下载地址", rejection[0]);
        } finally {
            plugin.handleOnDestroy();
        }
    }
}
