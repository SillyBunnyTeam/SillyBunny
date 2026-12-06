plugins {
    `embedded-kotlin`
    `java-gradle-plugin`
}

dependencies {
    compileOnly(libs.android.gradle.api)
    testImplementation(libs.junit)
}

tasks.test {
    useJUnit()
}

gradlePlugin {
    plugins {
        register("sillybunnyNotices") {
            id = "sillybunny.notices"
            implementationClass = "io.github.sillybunnyteam.sillybunny.buildlogic.NoticesPlugin"
        }
        register("sillybunnyRuntimePackaging") {
            id = "sillybunny.runtime-packaging"
            implementationClass = "io.github.sillybunnyteam.sillybunny.buildlogic.RuntimePackagingPlugin"
        }
    }
}
