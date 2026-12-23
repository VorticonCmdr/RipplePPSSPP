# The browser host, added to PPSSPP's own build with -DRIPPLE_HOST=<this folder>.
add_executable(rippleppsspp host.cpp lab.cpp pointing.cpp system.cpp ${CMAKE_SOURCE_DIR}/headless/Compare.cpp)
target_link_libraries(rippleppsspp Core)

set(assets ${CMAKE_SOURCE_DIR}/assets)
set(preload)
# What a game can ask for: PSP fonts, compatibility settings, and the system dialogs' text and images.
foreach(name flash0 compat.ini knownfuncs.ini lang langregion.ini ppge_atlas.meta ppge_atlas.zim)
	list(APPEND preload "SHELL:--preload-file ${assets}/${name}@/assets/${name}")
endforeach()

# Set to -O1 while debugging: the optimized link takes most of a minute.
set(RIPPLE_LINK_FLAGS "" CACHE STRING "Extra link flags for the browser build")

target_link_options(rippleppsspp PRIVATE
	${RIPPLE_LINK_FLAGS}
	${preload}
	-lworkerfs.js
	-sENVIRONMENT=worker -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createPPSSPP
	-sEXPORTED_RUNTIME_METHODS=FS,MEMFS,WORKERFS,GL,HEAPU8,HEAP16,stringToNewUTF8
	-sEXPORTED_FUNCTIONS=_malloc,_free
	-sINVOKE_RUN=0 -sEXIT_RUNTIME=0
	-sMIN_WEBGL_VERSION=2 -sMAX_WEBGL_VERSION=2 -sOFFSCREENCANVAS_SUPPORT=1
	-sINITIAL_MEMORY=1073741824 -sSTACK_SIZE=4194304 -sDEFAULT_PTHREAD_STACK_SIZE=2097152
	-sPTHREAD_POOL_SIZE=12 -sPTHREAD_POOL_SIZE_STRICT=0)
set_target_properties(rippleppsspp PROPERTIES RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/../web)
