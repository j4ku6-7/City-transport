// The Android app: the game's own files (one folder up) served to a WebView from inside the APK.
// Build:  cd android && ./gradlew assembleDebug    → app/build/outputs/apk/debug/app-debug.apk
plugins {
    id("com.android.application")
}

android {
    namespace = "app.citytransport"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.citytransport"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // (signed with the debug key unless a release key is set up: fine to install by hand, not for the Play Store)
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
}

// the game's files, copied into the APK's assets at build time (so they aren't kept twice in the repository)
abstract class CopyGame : DefaultTask() {
    @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) abstract val game: ConfigurableFileCollection
    @get:OutputDirectory abstract val out: DirectoryProperty
    @get:Inject abstract val fs: FileSystemOperations
    @TaskAction fun run() {
        fs.sync { from(game); into(out) }
    }
}
val copyGame = tasks.register<CopyGame>("copyGame") {
    game.from(fileTree(rootDir.parentFile) {
        include("index.html", "manifest.webmanifest", "css/**", "js/**", "vendor/**", "data/**", "icons/**")
    })
}
androidComponents {
    onVariants { v -> v.sources.assets?.addGeneratedSourceDirectory(copyGame, CopyGame::out) }
}
